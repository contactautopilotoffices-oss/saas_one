-- =====================================================================
-- Make sensitive storage buckets private
-- Branch: feature/private-storage-buckets
--
-- RUN ONLY AFTER the branch's code is live in production. The code serves
-- these buckets to signed-in users through /api/storage and sends signed links
-- to people who cannot sign in (vendors, WhatsApp media, e-mails).
--
-- Nothing here moves, renames or deletes a file, and no stored link is changed.
-- Each step is undone by the matching line in ROLLBACK.
-- Run one group, test (see checklist), then run the next.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 0. CHECK FIRST: current state (read-only)
-- ---------------------------------------------------------------------
SELECT id, public
FROM storage.buckets
WHERE id IN (
  'feedback','feedback-attachments','meter-readings','visitor-photos',
  'vendor-kyc','payment_proofs','procurement_quotations','procurement_requisitions',
  'delivery-challans','hr-ticket-attachments','ppm-attachments','guest-photos'
)
ORDER BY id;


-- ---------------------------------------------------------------------
-- GROUP A: web-only buckets (the mobile app never shows these files).
-- Safe as soon as the web code is live.
-- ---------------------------------------------------------------------
UPDATE storage.buckets SET public = false
WHERE id IN ('feedback', 'feedback-attachments', 'meter-readings', 'visitor-photos');


-- ---------------------------------------------------------------------
-- GROUP B: buckets the mobile app also shows.
-- Run ONLY after the mobile app update that opens these files through the
-- signed-in proxy is released and installed. Until then the phone opens the
-- public link, which stops working once the bucket is private.
-- Run one line at a time if you prefer, starting with the small ones.
-- ---------------------------------------------------------------------
-- UPDATE storage.buckets SET public = false WHERE id = 'vendor-kyc';               --   0 files
-- UPDATE storage.buckets SET public = false WHERE id = 'delivery-challans';        --   1 file
-- UPDATE storage.buckets SET public = false WHERE id = 'payment_proofs';           --   4 files
-- UPDATE storage.buckets SET public = false WHERE id = 'guest-photos';             --  16 files
-- UPDATE storage.buckets SET public = false WHERE id = 'procurement_quotations';   --  17 files
-- UPDATE storage.buckets SET public = false WHERE id = 'procurement_requisitions'; --  91 files
-- UPDATE storage.buckets SET public = false WHERE id = 'hr-ticket-attachments';    -- 115 files
-- UPDATE storage.buckets SET public = false WHERE id = 'ppm-attachments';          -- 196 files


-- ---------------------------------------------------------------------
-- ROLLBACK: make a bucket public again (instant, nothing else to undo)
-- ---------------------------------------------------------------------
-- Group A:
-- UPDATE storage.buckets SET public = true
-- WHERE id IN ('feedback', 'feedback-attachments', 'meter-readings', 'visitor-photos');
--
-- Group B (one line per bucket you flipped):
-- UPDATE storage.buckets SET public = true WHERE id = 'vendor-kyc';
-- UPDATE storage.buckets SET public = true WHERE id = 'delivery-challans';
-- UPDATE storage.buckets SET public = true WHERE id = 'payment_proofs';
-- UPDATE storage.buckets SET public = true WHERE id = 'guest-photos';
-- UPDATE storage.buckets SET public = true WHERE id = 'procurement_quotations';
-- UPDATE storage.buckets SET public = true WHERE id = 'procurement_requisitions';
-- UPDATE storage.buckets SET public = true WHERE id = 'hr-ticket-attachments';
-- UPDATE storage.buckets SET public = true WHERE id = 'ppm-attachments';
