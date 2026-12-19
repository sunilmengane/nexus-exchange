-- C7-09 · EC-PI-08 · P6-02 · 08 §5.1 · CLAUDE.md rules 5, 6, 15
-- Card payments that never confirm, and card webhooks:
--  - payment.card_started (written when a card payment is created) -> q_payment_events, where a
--    consumer sets the delayed status check (payments.card_unconfirmed_minutes);
--  - integration.provider_event_received (written by the webhook intake once per stored provider
--    event) -> q_payment_events, where the card consumer applies the event to its payment intent.
-- Additive: a running app without these consumers leaves the messages on the queue.
insert into jobs.event_route (event_type, queue) values
  ('payment.card_started', 'q_payment_events'),
  ('integration.provider_event_received', 'q_payment_events');
