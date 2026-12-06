import { z } from 'zod';

// Runtime validation of the external API responses. The matching TypeScript
// shapes in types/api.ts are written out by hand rather than derived with
// z.infer: `.passthrough()` (we keep unknown upstream fields) adds a string
// index signature to the inferred type, which would leak into every consumer.

const StreamFreeTeamSchema = z.object({
  name: z.string().optional(),
  logo: z.string().nullish(),
}).passthrough();

const StreamFreeSourceSchema = z.object({
  quality: z.string(),
  url: z.string(),
  live: z.boolean(),
}).passthrough();

const StreamFreeSourcesSchema = z.object({
  sources: z.array(StreamFreeSourceSchema),
}).passthrough();

export const StreamFreeMatchSchema = StreamFreeSourcesSchema.extend({
  // Since December 2026 the feed sends one embed URL in `iframe` (plus
  // `additional_sources`) instead of a `sources` list. Either shape is valid; a
  // match with neither simply has no streams, rather than failing the whole feed.
  sources: z.array(StreamFreeSourceSchema).optional(),
  iframe: z.string().nullish(),
  // Never sent non-empty yet, so its item shape is unknown: read defensively in code.
  additional_sources: z.array(z.unknown()).nullish(),
  id: z.string().optional(),
  name: z.string(),
  category: z.string(),
  league: z.string().nullish(),
  stream_key: z.string(),
  match_timestamp: z.number().nullish(),
  thumbnail_url: z.string().nullish(),
  team1: StreamFreeTeamSchema.nullish(),
  team2: StreamFreeTeamSchema.nullish(),
});

export const StreamFreeStreamsResponseSchema = z.object({
  count: z.number().int().nonnegative(),
  streams: z.array(StreamFreeMatchSchema),
}).passthrough();

export const StreamFreeSourcesResponseSchema = StreamFreeSourcesSchema.extend({
  stream_key: z.string(),
});

export const StreamFreeCategoriesResponseSchema = z.object({
  categories: z.array(z.string()),
}).passthrough();

const ChannelOptionSchema = z.object({
  name: z.string(),
  iframe: z.string(),
});


// ─── angulismotv feed ────────────────────────────────────────────────────────

const AngulismoChannelSchema = z.object({
  name: z.string(),
  logo: z.string().optional(),
  options: z.array(ChannelOptionSchema).optional(),
}).passthrough();

const AngulismoEventSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  evento: z.string().optional(),
  fecha: z.string().optional(),
  competencia: z.string().optional(),
  logoUrl: z.string().optional(),
  canales: z.array(AngulismoChannelSchema).optional(),
}).passthrough();

export const AngulismoDataSchema = z.object({
  events: z.array(AngulismoEventSchema).default([]),
  channels: z.array(AngulismoChannelSchema).default([]),
}).passthrough();

export type AngulismoData = z.infer<typeof AngulismoDataSchema>;
