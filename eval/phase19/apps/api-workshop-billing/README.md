# Workshop Billing API

A small JSON API for a joinery workshop: it prices quotes, keeps the parts catalogue, and
records customer orders. Runs on Node 18 or newer with no dependencies:

```sh
node server.mjs          # listens on http://127.0.0.1:4290
```

Every response is JSON. Validation failures return `400` with `{"error": "<reason>"}`,
unknown ids return `404`, and rule violations return `409`.

## Quotes

`POST /api/quotes`

```json
{ "subtotal": 100, "tax": 10, "discountPercent": 10 }
```

Returns the priced quote:

```json
{ "subtotal": 100, "tax": 10, "discountPercent": 10, "discount": 10, "total": 100 }
```

- `subtotal`, `tax` and `discountPercent` are required numbers of `0` or more.
- `discountPercent` cannot exceed `100`.
- `discount` is `subtotal × discountPercent / 100`, rounded to cents.
- `total` is `subtotal + tax − discount`, rounded to cents.

## Parts

| Method | Path | Behaviour |
|---|---|---|
| GET | `/api/parts` | Lists parts; `?name=` filters by name (case-insensitive) |
| POST | `/api/parts` | Creates a part; `201` with the part. Body: `{ "name", "unitPrice", "stock" }` |
| PUT | `/api/parts/:id` | Updates `unitPrice` and/or `stock` |

Rules: `name` is 1–80 characters and unique (case-insensitive, `409` otherwise);
`unitPrice` is a number of `0` or more; `stock` is a whole number of `0` or more.

## Customers

| Method | Path | Behaviour |
|---|---|---|
| GET | `/api/customers` | Lists customers |
| GET | `/api/customers/:id` | One customer |
| POST | `/api/customers` | Creates a customer; `201`. Body: `{ "name", "email", "terms"? }` |

Rules: `name` is 1–80 characters; `email` is a valid address and unique (`409` otherwise).

## Orders

| Method | Path | Behaviour |
|---|---|---|
| GET | `/api/orders` | Lists orders; `?status=new` or `?status=shipped` filters |
| GET | `/api/orders/:id` | One order |
| POST | `/api/orders` | Creates an order in status `new`; `201` with the order |
| POST | `/api/orders/:id/ship` | Moves a `new` order to `shipped`; `409` if it was already shipped |

Create body: `{ "customerId": "c1", "lines": [{ "partId": "p1", "quantity": 4 }] }`.

Rules: `customerId` must name an existing customer; `lines` needs at least one line; every
`partId` must exist and every `quantity` must be a whole number of at least 1. The order is
priced from the part list at the time of ordering: `subtotal` is the sum of
`unitPrice × quantity`, `tax` is 8% of the subtotal, and `total` is `subtotal + tax`.
