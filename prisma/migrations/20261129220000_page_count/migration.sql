-- The number of items a product page says the pack holds ("emb. 20 un" at
-- Continente, "20 Un" at Pingo Doce), where its label is a count rather than a
-- weight (the owner's yes, 29 November 2026). Empty until the nightly crawls
-- read the pages; used for eggs, coffee capsules and tea sachets.
ALTER TABLE "CatalogueProduct" ADD COLUMN "pageCount" INTEGER;
