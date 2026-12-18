-- C8-02 · 08 §5.1 · CLAUDE.md rules 3, 15 · Card payment events reach the transfer steps queue,
-- where the consumer transfer.on-payment funds the transfer (10 §3 P-01) or returns it to
-- AWAITING_PAYMENT. Additive: the running app ignores a queue it has no consumer for.
insert into jobs.event_route (event_type, queue) values
  ('payment.captured', 'q_transfer_steps'),
  ('payment.failed', 'q_transfer_steps');
