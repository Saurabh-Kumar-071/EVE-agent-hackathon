---
description: Rules for comparing part-load freight quotes, minimum chargeable weights, minimum flat charges, unquoted door delivery, volumetric weight, GST, and transit deadlines.
---

# Freight Math & Quotation Rules

Always rely on the `compare_quotations` and `recommend_transporter` tool outputs rather than mental arithmetic.

1. **Chargeable weight:** `max(actualWeightKg, volumetricWeightKg, minChargeableWeightKg)`.
   - Never compare raw per-kg rates without checking minimum chargeable weight (e.g., 1 tonne = 1,000 kg floor).
2. **Minimum flat charge vs minimum weight:** A minimum charge floor (`minFlatCharge`) can override `chargeableWeightKg * ratePerKg`.
3. **Unquoted extras:** When `"door delivery extra"` or `"loading extra"` has no quoted Rupee figure, treat the quote as **incomplete** and state the break-even threshold against the cheapest complete quote.
4. **GST normalization:** Always state whether GST is included or excluded.
5. **Transit deadlines:** When a consignment departs on day `D` with `min..max` transit days, check both earliest and latest arrival against the dealer's required deadline (`before Saturday` means strictly prior to Saturday). If uncertain or late, warn Sunita explicitly.
6. **Tiny consignments (e.g. <= 50 kg) with no quotes:** Do not invent rates; explain part-load minimum charge friction and recommend getting a parcel/courier comparison quote.
