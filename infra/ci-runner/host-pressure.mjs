// runs-on: CI. A build-check job (GitHub's machine or the workstation runner).
// Says how loaded the machine under a build-check job was (see README.md,
// "When a job fails on a time limit"). The tests hold real time limits (an
// app SQL statement stops at 5 s), so a job on a machine that stalls fails
// in files no change touched. This probe proves or rules that out.
//
//   bun infra/ci-runner/host-pressure.mjs sample <log>   every 2 s, until killed
//   bun infra/ci-runner/host-pressure.mjs report <log>   the summary of a log
//
// One sample holds:
//   lag    how late this process woke (ms): no CPU for it
//   fsync  one 4 KB write and fsync in the temp folder (ms): the disk the
//          tests' app databases use
//   pg     one small commit on the test Postgres (ms), when PROBE_DATABASE_URL
//          is set: its WAL flush
//   psi    the kernel's stall share of the last 2 s, for the whole machine
//          (/proc/pressure, percent): cpu some, io some, io full, memory some
//   thr    how long the job's own CPU limit held it back (ms, cgroup cpu.stat)
//   load   the 1 minute load average
//   disk   the busiest disk and its busy share (percent, /proc/diskstats)
// It reads /proc and /sys only, writes one probe file, and never fails a job.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STEP_MS = 2_000;
const [mode, logFile] = process.argv.slice(2);

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** The stall totals of /proc/pressure/<what>, in microseconds. */
function pressure(what) {
  const out = {};
  for (const line of read(`/proc/pressure/${what}`).split('\n')) {
    const total = /^(some|full) .*total=(\d+)/.exec(line);
    if (total) out[total[1]] = Number(total[2]);
  }
  return out;
}

/** How long the job's CPU limit held its processes back so far (microseconds). */
function throttled() {
  const hit = /throttled_usec (\d+)/.exec(read('/sys/fs/cgroup/cpu.stat'));
  return hit ? Number(hit[1]) : 0;
}

/** Each whole disk's busy time so far (ms): field 13 of /proc/diskstats. */
function disks() {
  const out = {};
  for (const line of read('/proc/diskstats').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 13 || !/^(nvme\d+n\d+|sd[a-z]+|vd[a-z]+|xvd[a-z]+)$/.test(f[2])) continue;
    out[f[2]] = Number(f[12]);
  }
  return out;
}

function fsyncMs(file) {
  const t = performance.now();
  try {
    const fd = fs.openSync(file, 'w');
    fs.writeSync(fd, Buffer.alloc(4096, 1));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
  } catch {
    return -1;
  }
  return Math.round(performance.now() - t);
}

async function sample() {
  const probeFile = path.join(os.tmpdir(), `host-pressure-${process.pid}.probe`);
  const url = process.env.PROBE_DATABASE_URL;
  // Bun's own Postgres client; one connection, kept. A commit that takes an
  // id makes Postgres flush its WAL, and leaves nothing behind.
  const sql = url && globalThis.Bun ? new globalThis.Bun.SQL(url, { max: 1 }) : null;
  const pgMs = async () => {
    if (!sql) return -1;
    const t = performance.now();
    try {
      await sql`select pg_current_xact_id()`;
    } catch {
      return -1;
    }
    return Math.round(performance.now() - t);
  };
  const share = (now, was, ms) => Math.round((((now ?? 0) - (was ?? 0)) / 1000 / ms) * 100);

  let was = { t: performance.now(), cpu: pressure('cpu'), io: pressure('io') };
  Object.assign(was, { mem: pressure('memory'), thr: throttled(), disks: disks() });
  for (;;) {
    await new Promise((r) => setTimeout(r, STEP_MS));
    const woke = performance.now();
    const ms = woke - was.t;
    const fsync = fsyncMs(probeFile);
    const pg = await pgMs();
    const now = { t: woke, cpu: pressure('cpu'), io: pressure('io') };
    Object.assign(now, { mem: pressure('memory'), thr: throttled(), disks: disks() });
    let disk = '-';
    let busy = 0;
    for (const [name, ticks] of Object.entries(now.disks)) {
      const pct = Math.round(((ticks - (was.disks[name] ?? ticks)) / ms) * 100);
      if (pct >= busy) [disk, busy] = [name, pct];
    }
    const row = {
      at: new Date().toISOString().slice(11, 19),
      lag: Math.round(ms - STEP_MS),
      fsync,
      pg,
      cpu: share(now.cpu.some, was.cpu.some, ms),
      io: share(now.io.some, was.io.some, ms),
      ioFull: share(now.io.full, was.io.full, ms),
      mem: share(now.mem.some, was.mem.some, ms),
      thr: Math.round((now.thr - was.thr) / 1000),
      load: Number(read('/proc/loadavg').split(' ')[0] || 0),
      disk,
      busy,
    };
    fs.appendFileSync(logFile, JSON.stringify(row) + '\n');
    // The probes' own time is not the next sample's lag.
    was = { ...now, t: performance.now() };
  }
}

function report() {
  const rows = read(logFile)
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  if (rows.length === 0) return console.log('host pressure: no samples');
  const line = (r) =>
    `${r.at}  lag ${r.lag} ms  fsync ${r.fsync} ms  pg ${r.pg} ms  psi cpu ${r.cpu}% io ${r.io}% io-full ${r.ioFull}% mem ${r.mem}%  cpu-limit ${r.thr} ms  load ${r.load}  ${r.disk} ${r.busy}%`;
  const keys = ['lag', 'fsync', 'pg', 'cpu', 'io', 'ioFull', 'mem', 'thr', 'load', 'busy'];
  console.log(
    `host pressure: ${rows.length} samples, ${rows[0].at} to ${rows.at(-1).at} UTC, ${os.availableParallelism()} CPUs seen`,
  );
  for (const key of keys) {
    const sorted = rows.map((r) => r[key]).sort((a, b) => a - b);
    const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    console.log(`  ${key.padEnd(7)} median ${at(0.5)}  p95 ${at(0.95)}  max ${sorted.at(-1)}`);
  }
  const slow = rows.filter((r) => r.lag >= 1000 || r.fsync >= 1000 || r.pg >= 1000);
  console.log(`  samples with a stall of 1 s or more (lag, fsync or pg): ${slow.length}`);
  const worst = [...rows]
    .sort((a, b) => Math.max(b.lag, b.fsync, b.pg) - Math.max(a.lag, a.fsync, a.pg))
    .slice(0, 25)
    .sort((a, b) => a.at.localeCompare(b.at));
  console.log('the 25 worst samples:');
  for (const r of worst) console.log('  ' + line(r));
  console.log('::group::every sample');
  for (const r of rows) console.log(line(r));
  console.log('::endgroup::');
}

if (mode === 'sample' && logFile) await sample();
else if (mode === 'report' && logFile) report();
else console.log('usage: host-pressure.mjs sample|report <log>');
