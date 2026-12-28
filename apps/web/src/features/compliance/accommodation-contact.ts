/**
 * Where a candidate asks for an adjustment: a short text and at most one email,
 * phone number or web address. Harly only shows it. It takes no request and
 * stores nothing about who needs what.
 */
import { z } from "zod";

export const ACCOMMODATION_CHANNELS = ["email", "phone", "url"] as const;
export type AccommodationChannel = (typeof ACCOMMODATION_CHANNELS)[number];

export const MAX_ACCOMMODATION_TEXT = 1000;

export type AccommodationContact = {
  text: string | null;
  channel: AccommodationChannel | null;
  value: string | null;
};

function isHttpsUrl(value: string): boolean {
  // The parser accepts tabs, line breaks and backslashes and rewrites them.
  if (!/^https:\/\/[^\s\\]+$/i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

const VALUES: Record<AccommodationChannel, (value: string) => boolean> = {
  email: (value) => value.length <= 254 && z.email().safeParse(value).success,
  phone: (value) => /^\+?[0-9 ().-]{3,39}$/.test(value) && value.replace(/\D/g, "").length >= 3,
  url: (value) => value.length <= 2000 && isHttpsUrl(value),
};

export function validAccommodationValue(channel: AccommodationChannel, value: string): boolean {
  return VALUES[channel](value);
}

/** The link for a valid contact, or null: a stored value is checked again before it becomes one. */
export function accommodationHref(channel: AccommodationChannel, value: string): string | null {
  if (!validAccommodationValue(channel, value)) return null;
  // Encoded, so an address cannot add headers ("?bcc=") to the message.
  if (channel === "email") return `mailto:${encodeURIComponent(value).replace("%40", "@")}`;
  if (channel === "phone") return `tel:${value.replace(/[^0-9+]/g, "")}`;
  return new URL(value).href;
}

/** What to show for the stored columns, or null when there is nothing to show. */
export function readAccommodationContact(row: {
  text: string | null;
  channel: string | null;
  value: string | null;
}): AccommodationContact | null {
  const text = row.text?.trim() || null;
  const channel = ACCOMMODATION_CHANNELS.find((known) => known === row.channel) ?? null;
  const usable = channel && row.value && validAccommodationValue(channel, row.value) ? row.value : null;
  if (!text && !usable) return null;
  return { text, channel: usable ? channel : null, value: usable };
}
