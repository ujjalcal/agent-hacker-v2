-- Step 4, run once on a database made in step 2, then run schema.sql.
-- Rebuilds `keys` so it accepts the `backup` scope. Refuses to run (CHECK
-- fails) if any key was already issued, so no key is ever dropped.
CREATE TABLE IF NOT EXISTS import_guard (x INTEGER CHECK (x = 0));
INSERT INTO import_guard (x) SELECT 1 WHERE EXISTS (SELECT 1 FROM keys);
DROP TABLE IF EXISTS keys;
