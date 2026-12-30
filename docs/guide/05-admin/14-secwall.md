# One security server for your boxes (Secwall)

Secwall is a small server of your own that stands behind the [edge guard](10-security.md#the-edge-guard) of your boxes. It gives each box the list of known attackers, and it shows you what each box refused.

## Do you need it?

- **One box:** no. The edge guard fetches the list itself. To see whom it refused, run `docker exec mantle_caddy guard blocked`.
- **Two boxes or more:** it helps. You look in one place, and one server talks to CrowdSec for all of them.

It needs its own small server with Docker: 1 GB of memory is enough. It has no MantleOS on it.

## Set it up

1. Point a name at the server, for example `secwall.example.com`. Open ports 80 and 443.
2. Copy the folder `infra/secwall` of the [MantleOS source](https://github.com/crossworks-engineering/mantle) to the server, and work in that folder.
3. Write the settings and start it:

   ```sh
   echo "MANTLE_SITE_ADDRESS=secwall.example.com" > .env
   echo "REGISTER_READ_KEY=$(openssl rand -hex 32)" >> .env
   chmod 600 .env
   mkdir -p register data/crowdsec country-list
   sudo chown 8421:8421 register data/crowdsec
   docker compose up -d
   ```

4. Make a key for each box. The command shows the key once:

   ```sh
   docker exec mantle_caddy guard bouncers add <box>
   ```

5. On the box, add these lines to `.env` and run `docker compose up -d --no-deps caddy`:

   ```sh
   MANTLE_EDGE_GUARD=watch
   MANTLE_EDGE_GUARD_LIST=https://secwall.example.com/guard-list
   MANTLE_EDGE_GUARD_LIST_KEY=<the key>
   ```

After a minute `docker logs mantle_caddy` on the box says how many known attackers it has. `watch` blocks nobody. Change it to `on` when you are ready, as in [the edge guard](10-security.md#the-edge-guard).

To stop a box's key, run `docker exec mantle_caddy guard bouncers delete <box>` on the server.

## See what was refused

Open `https://secwall.example.com/register` and type the `REGISTER_READ_KEY` from the server's `.env`. For each box you see its last report, the size of its list, and how many requests it refused. Below that are the callers: the address, the reason, the list it was on, and the first path it asked for.

A box reports every 5 minutes. It sends the address of a refused caller, never anything about people who got in.

To let somebody see some of the boxes only, give them a key of their own. Add it to the server's `.env` with the names of its boxes, and run `docker compose up -d register`:

```sh
REGISTER_SCOPED_KEYS="<a new key>=box-a,box-b"
```

That key opens the same page and shows those boxes only. Make the key with `openssl rand -hex 32`. For a second key, put a space and the next `<key>=<boxes>` in the same line.

If you have a [Control Center](https://github.com/crossworks-engineering/mantle/blob/main/docs/control-center.md) (Enterprise Edition), it shows the same beside your boxes. Open **Control Center > Secwall** and type the address of the server and a read key. Give each box the same name on both: its label or its host name in Control Center, for example `north` for `north.example.com`.

An agent can read the same. Give it an HTTP tool for `https://secwall.example.com/register/boxes` and `/register/blocks`, with the read key in the `Authorization` header. The [register's own page](https://github.com/crossworks-engineering/mantle/blob/main/infra/secwall/README.md) lists the filters.

## Lists and CrowdSec's plans

Secwall starts with CrowdSec's free community list. For longer lists, take a plan with CrowdSec in your own name and join the server to it:

```sh
docker exec mantle_caddy guard console enroll --name secwall --disable context <enrollment key>
# accept the server in CrowdSec's Console, then
docker restart mantle_caddy
```

- The lists come from CrowdSec under your plan. MantleOS does not supply them.
- Use secwall for boxes that you run yourself. Do not open it to other people's boxes.
- CrowdSec's [plan page](https://app.crowdsec.net/pricing) allows use for customers and other third parties in the paid plans, and not in the free one. It also counts engines. If you are not sure that your boxes behind one server fit your plan, ask CrowdSec.
- Lists of proxies, VPNs and hacked home devices hold addresses that real people use. Leave them out unless you want that.

To let a range in on every box, although it is on a list:

```sh
docker exec mantle_caddy guard allowlists create shared -d "why"
docker exec mantle_caddy guard allowlists add shared 198.51.100.0/24
```

The attack rules still work for that range. Each box takes the change within 6 hours.

## If secwall is down

The boxes stay open and keep the last list for 3 days. What they refuse in that time is not in the register.
