-- A background run is held by the box running it: renewed while it runs, taken up by another box once it stops renewing.
alter table runs add column claimed_at timestamptz;
