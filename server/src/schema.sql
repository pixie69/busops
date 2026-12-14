create table if not exists operators (
  id serial primary key,
  code text not null unique,
  name text not null,
  gst_rate_bp int not null default 500,
  cancel_policy jsonb not null default '[{"hoursBefore":24,"refundPct":90},{"hoursBefore":6,"refundPct":50},{"hoursBefore":0,"refundPct":0}]'
);
alter table operators add column if not exists logo_url text;

create table if not exists users (
  id serial primary key,
  operator_id int not null references operators(id),
  phone text not null,
  name text not null,
  role text not null check (role in ('owner','manager','clerk','agent','crew','platform')),
  active boolean not null default true,
  unique (operator_id, phone)
);

alter table users drop constraint if exists users_role_check;
alter table users add column if not exists email text;
alter table users add constraint users_role_check check (role in ('owner','manager','clerk','agent','crew','platform'));

create table if not exists otp_codes (
  user_id int primary key references users(id) on delete cascade,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0
);

create table if not exists buses (
  id serial primary key,
  operator_id int not null references operators(id),
  reg_no text not null,
  name text not null,
  layout jsonb not null,
  amenities text[] not null default '{}',
  unique (operator_id, reg_no)
);

-- Grid v2: a row is one seater long and a sleeper spans two rows; older layouts used one row per band.
alter table buses add column if not exists fixtures jsonb not null default '[]';
alter table buses add column if not exists grid smallint;
update buses b set grid = 2, layout = (
  select jsonb_agg(case when exists (select 1 from jsonb_array_elements(b.layout) x where x->>'deck' = s->>'deck' and x->>'type' = 'sleeper')
    then jsonb_set(s, '{row}', to_jsonb((s->>'row')::int * 2)) else s end order by o)
  from jsonb_array_elements(b.layout) with ordinality t(s, o))
where grid is null;
alter table buses alter column grid set default 2;

create table if not exists stops (
  id serial primary key,
  operator_id int not null references operators(id),
  name text not null,
  city text not null
);

create table if not exists routes (
  id serial primary key,
  operator_id int not null references operators(id),
  name text not null
);

create table if not exists route_stops (
  route_id int not null references routes(id) on delete cascade,
  seq int not null,
  stop_id int not null references stops(id),
  offset_min int not null,
  primary key (route_id, seq)
);

create table if not exists fares (
  route_id int not null references routes(id) on delete cascade,
  from_seq int not null,
  to_seq int not null,
  seat_type text not null,
  amount_paise int not null check (amount_paise >= 0),
  primary key (route_id, from_seq, to_seq, seat_type)
);

create table if not exists schedules (
  id serial primary key,
  operator_id int not null references operators(id),
  route_id int not null references routes(id),
  bus_id int not null references buses(id),
  depart_time time not null,
  days int[] not null,
  active boolean not null default true
);
alter table routes add column if not exists bus_id int references buses(id);
update routes r set bus_id = (select s.bus_id from schedules s where s.route_id = r.id order by s.id limit 1) where r.bus_id is null;

create table if not exists trips (
  id serial primary key,
  operator_id int not null references operators(id),
  schedule_id int not null references schedules(id),
  route_id int not null references routes(id),
  bus_id int not null references buses(id),
  travel_date date not null,
  departs_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled','cancelled','departed')),
  unique (schedule_id, travel_date)
);
create index if not exists trips_lookup on trips (operator_id, travel_date);

create table if not exists seat_inventory (
  trip_id int not null references trips(id) on delete cascade,
  seat_id text not null,
  booked bigint not null default 0,
  primary key (trip_id, seat_id)
);

create table if not exists holds (
  id uuid primary key default gen_random_uuid(),
  operator_id int not null references operators(id),
  trip_id int not null references trips(id),
  from_seq int not null,
  to_seq int not null,
  channel text not null,
  amount_paise int not null,
  expires_at timestamptz not null
);

create table if not exists hold_seats (
  hold_id uuid not null references holds(id) on delete cascade,
  trip_id int not null,
  seat_id text not null,
  seat_type text not null,
  fare_paise int not null,
  mask bigint not null,
  primary key (hold_id, seat_id)
);
create index if not exists hold_seats_lookup on hold_seats (trip_id, seat_id);

create table if not exists bookings (
  id serial primary key,
  pnr text not null unique,
  operator_id int not null references operators(id),
  trip_id int not null references trips(id),
  from_seq int not null,
  to_seq int not null,
  channel text not null,
  external_ref text,
  booked_by int references users(id),
  contact_phone text not null,
  total_paise int not null,
  refund_paise int not null default 0,
  commission_bp int not null default 0,
  status text not null default 'confirmed' check (status in ('confirmed','cancelled')),
  created_at timestamptz not null default now()
);
alter table bookings add column if not exists commission_bp int not null default 0;
create index if not exists bookings_trip on bookings (trip_id);

create table if not exists booking_seats (
  booking_id int not null references bookings(id) on delete cascade,
  seat_id text not null,
  passenger_name text not null,
  age int not null,
  gender text not null check (gender in ('M','F','O')),
  fare_paise int not null,
  mask bigint not null,
  status text not null default 'confirmed' check (status in ('confirmed','cancelled')),
  primary key (booking_id, seat_id)
);

create table if not exists payments (
  id serial primary key,
  operator_id int not null references operators(id),
  hold_id uuid not null,
  provider text not null,
  provider_order_id text not null unique,
  amount_paise int not null,
  checkout jsonb not null,
  status text not null default 'created' check (status in ('created','paid','refund_required')),
  booking_id int references bookings(id),
  created_at timestamptz not null default now()
);

create table if not exists ota_channels (
  id serial primary key,
  operator_id int not null references operators(id),
  provider text not null,
  api_key_hash text not null unique,
  config jsonb not null default '{}',
  active boolean not null default true
);

create table if not exists sync_events (
  id bigserial primary key,
  operator_id int not null,
  trip_id int not null,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists sync_events_pending on sync_events (id) where processed_at is null;

create table if not exists audit_log (
  id bigserial primary key,
  operator_id int not null,
  user_id int,
  action text not null,
  data jsonb not null,
  at timestamptz not null default now()
);

create table if not exists agent_accounts (
  user_id int primary key references users(id),
  operator_id int not null references operators(id),
  commission_bp int not null default 0 check (commission_bp between 0 and 5000)
);
drop table if exists wallet_entries;
alter table agent_accounts drop column if exists balance_paise;

create table if not exists seat_blocks (
  trip_id int not null references trips(id),
  seat_id text not null,
  channel text,
  reason text,
  release_at timestamptz,
  created_by int references users(id),
  created_at timestamptz not null default now(),
  primary key (trip_id, seat_id)
);

alter table booking_seats add column if not exists boarded_at timestamptz;
