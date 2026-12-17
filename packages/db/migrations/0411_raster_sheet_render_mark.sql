-- The preview of a raster or plot drawing (a 1-bit TIF, an Imagenation SMF,
-- an HP-GL/2 plot `.000`; docs/files.md, "Preview").
--
-- The Reader `drawing-raster` draws the whole sheet of such a file, and the
-- extract keeps it as an image file, a part of the drawing. From this
-- release that picture is marked as the file's render (`provenance`
-- `sidecar_render`, as a CAD drawing's), and the mark is what makes it the
-- file's preview. This marks the whole-sheet pictures made BEFORE the
-- release the same way, so a file read earlier shows its preview with no
-- read again.
--
-- Narrow by construction: only a picture of a file of these four types, the
-- one its Reader captioned "The whole sheet", with no mark yet. The title
-- block crops keep no mark. A photo TIFF has no such picture.
--
-- A data mark only: no file is read again, no model is called, no picture's
-- bytes change. Idempotent: a marked picture is not matched again.
UPDATE nodes p
SET data = p.data || '{"provenance": "sidecar_render"}'::jsonb
FROM nodes f
WHERE p.type = 'file'
  AND f.type = 'file'
  AND f.owner_id = p.owner_id
  AND p.data->>'sourceFileId' = f.id::text
  AND lower(f.data->>'extension') IN ('tif', 'tiff', 'smf', '000')
  AND NOT (p.data ? 'provenance')
  AND p.data->>'imageContext' LIKE '%Caption: The whole sheet%';
