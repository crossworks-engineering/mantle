/**
 * Showing a stored image to the person you're talking to.
 *
 * Every other image tool in the stack turns pixels into words —
 * `extract_from_image` OCRs, the vision worker describes. This one goes the
 * other way, and exists because some answers cannot be said. A manual's
 * screenshot of a settings screen, a wiring diagram, a chart: describing them
 * is a poor substitute for putting them in front of someone. Since the
 * extractor now pulls those pictures out of documents and stores them as
 * ordinary image files, the missing piece was simply the ability to hand one
 * back.
 *
 * Nothing is generated, fetched or transformed here — this only re-serves
 * bytes the owner already has, addressed by node id.
 *
 * ## Surfaces
 *
 * Web `/assistant` renders a `ToolArtifact` as a strip below the reply;
 * Telegram has no artifact channel and needs an explicit `sendPhoto`, exactly
 * as `generate_image` does. Both are covered, because a tool that silently
 * shows nothing on one of the two surfaces is worse than one that refuses.
 *
 * This is the UNPLACED path. To put a picture at a chosen point (in a page,
 * or now in a chat reply) the agent writes `![alt](media:<file-id>)` there and
 * doesn't call this at all. Same node id, different placement. A reply that
 * does both for one file has its gallery copy dropped at finalize (run-turn.ts)
 * so the picture appears once, where it was placed.
 */

import { fileById, readFileById } from '@mantle/files';
import { accountForSurface, sendPhoto } from '@mantle/telegram';
import { nodeUrl } from '@mantle/content';
import type {
  BuiltinToolDef,
  ToolArtifact,
  ToolHandlerResult,
  ToolModelImage,
  ToolPrecondition,
} from './types';
import { str } from './coerce';
import { notFound, toolError } from './errors';

import { CS } from './client-sourced-rule';

const IMAGE_FILE_ID_PRE: readonly ToolPrecondition[] = [
  {
    kind: 'node_exists',
    param: 'file_id',
    nodeType: 'file',
    lookup: 'search_nodes / file_list',
  },
];

/** Ceiling on what we'll inline as base64 in a turn response. Extracted
 *  document images are screenshots and diagrams — comfortably under this —
 *  but a full-page scan can be much larger, and a 20 MB base64 blob in the
 *  reply JSON would hurt every surface that has to carry it. */
const MAX_INLINE_IMAGE_BYTES = 6_000_000;

const show_image: BuiltinToolDef = {
  slug: 'show_image',
  usageTier: 5,
  policy: {
    matrix: { action: 'read', param: 'file_id', kinds: ['file'] },
    // Audit only: the row names it (the queue asks nothing of it).
    itemArgs: [{ param: 'file_id', least: 'none' }],
    effect: 'write',
    spends: 'none',
    scope: 'any',
    clientSourced: CS.free('shows a file in this chat'),
  },
  name: 'Show an image',
  description:
    "Display a stored image to the person you're talking to, and let you see it too: returns the file's metadata, renders the picture BELOW your reply (not at the point you called it), and hands the picture to you when your model reads images (PNG, JPEG, WebP, GIF). Use it to look at an uploaded picture before you describe or redraw it. Use for a one-off visual answer (a diagram, a chart, a screenshot someone asked to see) and on Telegram, which this is the only way to reach. **To place a picture at a chosen spot in the reply or in a page, write `![alt](media:<file-id>)` there instead; to quote a document's text use `file_read`.** Images pulled out of documents (tagged `extracted-image`) are the common case: locate one with `search_nodes`. Re-serves stored bytes only; generates nothing.",
  preconditions: IMAGE_FILE_ID_PRE,
  inputSchema: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        format: 'uuid',
        description:
          "The image file's node id (UUID) — from `search_nodes` / `file_list`. Must be a file whose stored bytes are an image.",
      },
      caption: {
        type: 'string',
        description:
          "Optional one-line caption shown with the image. Defaults to the file's own title, which for an extracted document image already names the document and the step.",
      },
    },
    required: ['file_id'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const fileId = str(input.file_id);
    if (!fileId) return { ok: false, error: 'file_id required' };

    const meta = await fileById({ ownerId: ctx.ownerId, fileId });
    if (!meta) return notFound('file', fileId, 'search_nodes / file_list');

    const mimeType = meta.mimeType ?? 'application/octet-stream';
    if (!mimeType.startsWith('image/')) {
      return {
        ok: false,
        error: `file ${fileId} is ${mimeType}, not an image — show_image can only display images. To read this file's text use file_read; to find the images extracted from it, search_nodes for tag 'extracted-image'.`,
      };
    }

    const fetched = await readFileById({ ownerId: ctx.ownerId, fileId });
    if (!fetched) {
      return {
        ok: false,
        error: `file ${fileId} has no readable bytes in storage (the node exists but its object is missing). Pick a different image with search_nodes, or tell the user the original is unavailable.`,
      };
    }
    if (fetched.bytes.length > MAX_INLINE_IMAGE_BYTES) {
      // Deliberately not a silent downscale: resampling someone's diagram
      // without saying so is its own bug. Link it instead.
      return {
        ok: false,
        error: `That image is ${Math.round(fetched.bytes.length / 1_000_000)} MB, too large to show inline. Link the user to ${nodeUrl(fileId)} instead.`,
      };
    }

    const caption = str(input.caption) || meta.title || undefined;

    // Telegram delivery — no artifact channel on that surface.
    let telegramMessageId: number | null = null;
    if (ctx.surface?.kind === 'telegram') {
      try {
        const account = await accountForSurface(ctx.surface.accountId);
        if (account) {
          telegramMessageId = await sendPhoto(account, ctx.surface.telegramChatId, fetched.bytes, {
            replyTo: ctx.surface.replyToTelegramMessageId,
            ...(caption ? { caption } : {}),
          });
        }
      } catch (err) {
        // Mirrors generate_image: a delivery failure is surfaced on the trace
        // but doesn't void the call — the artifact below may still land.
        ctx.step?.setMeta({
          telegram_send_error: toolError(err, 'generate_image telegram').error,
        });
      }
    }

    ctx.step?.setMeta({
      file_id: fileId,
      bytes: fetched.bytes.length,
      mime: mimeType,
      telegram_message_id: telegramMessageId,
    });

    const artifact: ToolArtifact = {
      kind: 'image',
      mimeType,
      base64: fetched.bytes.toString('base64'),
      nodeId: fileId,
      ...(caption ? { caption } : {}),
      producedBy: 'show_image',
    };

    // The model sees what it showed (2026-12-09): an agent asked to describe or
    // redraw an uploaded picture had only its metadata and could not. The bytes
    // go as a model image, never in `output`; the tool loop gates it like a
    // user's attachment (a text-only model gets a note, a picture past the
    // model's limit is left out with a note, at most a few per turn).
    const modelMime = modelImageMime(mimeType);
    return {
      ok: true,
      // Metadata only in the text the model reads; the picture itself rides
      // in `modelImages` below.
      output: {
        shown: true,
        fileId,
        title: meta.title,
        mimeType,
        bytes: fetched.bytes.length,
        url: nodeUrl(fileId),
        ...(telegramMessageId != null
          ? { telegramMessageId, deliveredVia: 'telegram' }
          : { deliveredVia: 'web', note: 'Rendered inline in the assistant reply.' }),
      },
      artifacts: [artifact],
      ...(modelMime ? { modelImages: [{ mimeType: modelMime, base64: artifact.base64 }] } : {}),
    };
  },
};

/** The image types a model reads (ToolModelImage); others are shown to the
 *  person only. `image/jpg` is a common mislabel of JPEG. */
function modelImageMime(mime: string): ToolModelImage['mimeType'] | null {
  const m = mime.toLowerCase();
  if (m === 'image/png' || m === 'image/webp' || m === 'image/gif') return m;
  if (m === 'image/jpeg' || m === 'image/jpg') return 'image/jpeg';
  return null;
}

export const IMAGE_TOOLS: readonly BuiltinToolDef[] = [show_image];
