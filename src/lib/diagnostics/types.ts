// A client (0294): a business we automate for. Its own row, never a
// company on the platform.

export const CLIENT_SOURCES = [
  { value: "referral", label: "Referral" },
  { value: "peer_group", label: "Peer group" },
  { value: "association", label: "Association" },
  { value: "lift", label: "LIFT" },
  { value: "other", label: "Other" },
] as const;
export type ClientSource = (typeof CLIENT_SOURCES)[number]["value"];

export type ClientRow = {
  id: string;
  name: string;
  owner_name: string | null;
  owner_email: string | null;
  industry: string | null;
  employee_count: number | null;
  city: string | null;
  country: "CA" | "US" | null;
  source: ClientSource | null;
  notes: string | null;
  archived_at: string | null;
  created_at: string;
};
export const CLIENT_COLUMNS =
  "id, name, owner_name, owner_email, industry, employee_count, city, country, source, notes, archived_at, created_at";
