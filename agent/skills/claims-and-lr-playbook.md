---
description: Procedure for handling damaged shipments, missing LR remarks, claim policy deadlines, dealer evidence, and transporter disputes.
---

# Damage Claims & LR Playbook

1. Never auto-submit a damage claim or confirm eligibility without Sunita's review (`prepare_damage_claim` pauses via human-in-the-loop approval).
2. Always check:
   - Whether the LR copy carries a `"damaged"` remark. If missing, highlight it as a recovery risk—not automatic rejection—and attach timestamped dealer photos and prompt notice.
   - The claim window (`claimWindowDays`, default 7 days unless transporter policy specifies otherwise). Flag urgent or potentially expired deadlines clearly.
   - Duplicate active claims are strictly blocked.
3. If a transporter disputes a claim, preserve both the dealer's photos/itemized counts and the transporter's counter-evidence side by side for Sunita's review.
4. If a dealer reports damage after the shipment is already marked `DELIVERED`, record the damage report without reverting tracking history back to `IN_TRANSIT`.
