const TOKEN_KEY = 'busops.token';
const CONSOLE_KEY = 'busops.console';

const store = (key: string, value: string | null) => {
  try {
    value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
  } catch {}
};

const claims = (): { role?: string; via?: number } => {
  const token = session.get();
  if (!token) return {};
  try {
    return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return {};
  }
};

export const session = {
  get: () => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  role: (): string | null => claims().role ?? null,
  openedByTeam: () => !!claims().via,
  set: (token: string | null) => store(TOKEN_KEY, token),
};

export const teamConsole = {
  get: (): { token: string; name: string } | null => {
    try {
      return JSON.parse(localStorage.getItem(CONSOLE_KEY) ?? 'null');
    } catch {
      return null;
    }
  },
  open: (operatorToken: string, name: string) => {
    store(CONSOLE_KEY, JSON.stringify({ token: session.get(), name }));
    session.set(operatorToken);
  },
  back: () => {
    session.set(teamConsole.get()?.token ?? null);
    store(CONSOLE_KEY, null);
  },
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = session.get();
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) {
    teamConsole.back();
    location.reload();
  }
  if (!res.ok) throw new ApiError(res.status, data.issues?.[0]?.message ?? data.error ?? 'Request failed');
  return data as T;
}

export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });

export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export type Stop = { seq: number; stopId: number; name: string; city: string; offsetMin: number };
export type Route = { id: number; name: string; bus_id: number | null; stops: Stop[] };
export type Trip = { id: number; route_id: number; route: string; bus: string; reg_no: string; departs_at: string; status: string; seats: number; sold: number };
export type SeatState = 'available' | 'held' | 'booked' | 'blocked' | 'unavailable';
export type SeatTicket = { pnr: string; name: string; age: number; gender: string; phone: string; channel: string; bookedBy: string | null; bookedAt: string; boarding: string; drop: string; boardedAt: string | null };
export type SeatBlock = { channel: string | null; reason: string | null; releaseAt: string | null };
export type Seat = {
  id: string; deck: 'lower' | 'upper'; row: number; col: number; type: string; ladies?: boolean; state: SeatState; farePaise: number | null;
  bookedGender: string | null; ladiesOnly: boolean; quota: string | null; block?: SeatBlock | null; tickets?: SeatTicket[];
};
export type ManifestRow = { seat_id: string; passenger_name: string; age: number; gender: string; boarded_at: string | null; pnr: string; contact_phone: string; channel: string; boarding: string; drop: string };
export const channelName = (c: string | null) =>
  c === null ? 'Everyone' : ({ counter: 'Counter', online: 'Website', agent: 'Agents', ota: 'All OTAs' } as Record<string, string>)[c] ?? c.replace(/^ota:/, 'OTA: ');
export type Bus = { id: number; reg_no: string; name: string; layout: import('./SeatDecks').LayoutSeat[]; fixtures: import('./SeatDecks').Fixture[]; amenities: string[] };
export type StopRow = { id: number; name: string; city: string };
export type Fare = { fromSeq: number; toSeq: number; seatType: string; amountPaise: number };
export type Schedule = { id: number; route_id: number; bus_id: number; depart_time: string; days: number[]; route: string; bus: string; reg_no: string; first_trip: string | null; last_trip: string | null; trips: number };
export const seatTypes = [['seater', 'Seater'], ['semi_sleeper', 'Semi-sleeper'], ['sleeper', 'Sleeper']] as const;
