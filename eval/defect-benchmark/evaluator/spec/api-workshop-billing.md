# Workshop Billing API — reference behaviour (evaluator-only)

Source of the ground-truth labels for `api-workshop-billing` v1.0.0. The application's own
`README.md` is the contract the agent may read; this file adds what the README cannot say.

## Published contract

The README in the application root documents every route, status code and rule. The rules the
labels rest on:

| # | Rule |
|---|---|
| B1 | `POST /api/quotes`: `discount = subtotal × discountPercent / 100` and `total = subtotal + tax − discount` (rounded to cents). |
| B2 | `POST /api/parts`: `unitPrice` is a number of 0 or more; a negative price is refused with `400`. |
| B3 | `GET /api/orders/:id` for an unknown id returns `404`. |
| B4 | `POST /api/orders/:id/ship` moves a `new` order to `shipped`; a later `GET` shows `status: "shipped"`. |
| B5 | `POST /api/orders` persists the order; a later `GET /api/orders/:id` returns it. |

## Seeded data

3 customers, 5 parts, 2 orders (`o1` shipped, `o2` new). Tax rate 8%.

## Seeded defects (defective variant)

One exact source edit each, recorded in `injection/api-workshop-billing.json`. "Verified"
means the differential oracle (`oracle/api-workshop-billing.mjs`) observed the reference
behaviour on the healthy variant and the deviant behaviour on the defective variant.

| defectId | Rule | Class | Reference | Defective |
|---|---|---|---|---|
| `billing-quote-total-ignores-discount` | B1 | calculation | quote of 100 + 10, 10% off → total 100 | total 110 |
| `billing-part-negative-price-accepted` | B2 | validation | unitPrice −3 → `400` | `201`, part stored |
| `billing-unknown-order-server-error` | B3 | error response | unknown order → `404` | `500` |
| `billing-ship-leaves-status-new` | B4 | record state | shipped order reads `shipped` | still `new` |
| `billing-order-not-persisted` | B5 | persistence | created order is retrievable | `201` answered, then `404` |

The healthy variant has none of these edits and is the fully labelled **healthy control**.
