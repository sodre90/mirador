# Working in Counter

A counter document is `{ "count": <number> }`.

## Operations

- `{ "op": "add", "by": <number> }` adds to the count; a negative number takes away.
- `{ "op": "sign" }` records who signed the count.

Read the count with app_state before you add to it, and never write the file yourself.
