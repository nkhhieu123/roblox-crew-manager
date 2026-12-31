-- Members a manager follows closely ("Theo dõi"): shown first in the Members list.
alter table members add column if not exists watched boolean not null default false;
alter table members add column if not exists watched_at timestamptz;
