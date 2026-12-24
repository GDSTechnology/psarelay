-- 0036_ticket_number_index — find a mirrored ticket by its number without reading the whole mirror.
--
-- Every record type shares shadow_record, so a lookup by ticket number read all rows (1.6 s with 505,000 of them).
-- lower() because text compares case-insensitively; text_pattern_ops so "T20261224" (starts with) uses it too.
-- Only tickets are in it, so it stays small. Building it holds up mirror writes for a few seconds.
CREATE INDEX IF NOT EXISTS shadow_record_ticket_number
  ON shadow_record (lower(data->>'ticketNumber') text_pattern_ops)
  WHERE entity = 'Tickets';
