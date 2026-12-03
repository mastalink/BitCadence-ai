# Core performance budgets: reference-profile-a

Machine class: Windows AMD64, 32 logical CPUs, Python 3.14.3. Budgets status: proposed.

| Backend | Operation | Workers | Samples | Errors | Empty | p50 ms | p95 ms | p99 ms | ops/s |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| local | lease_next | 1 | 500 | 0 | 0 | 37.88 | 47.35 | 56.16 | 25.7 |
| local | lease_next | 10 | 500 | 0 | 0 | 130.32 | 159.86 | 171.89 | 74.7 |
| local | lease_next | 100 | 1000 | 0 | 108 | 2109.0 | 8307.32 | 8855.45 | 33.2 |
| local | event_append | 1 | 500 | 0 | 0 | 2.21 | 3.12 | 4.5 | 419.2 |
| local | event_append | 10 | 500 | 0 | 0 | 28.03 | 34.86 | 40.14 | 362.0 |
| local | event_append | 100 | 1000 | 0 | 0 | 232.97 | 332.9 | 348.12 | 398.5 |
| local | approval_view | 1 | 500 | 0 | 0 | 9.37 | 11.83 | 12.79 | 105.4 |
| local | approval_view | 10 | 500 | 0 | 0 | 34.61 | 40.91 | 62.16 | 280.5 |
| local | approval_view | 100 | 1000 | 0 | 0 | 366.06 | 578.1 | 727.74 | 247.1 |

## Budget misses

- local lease_next @100: empty 108 over budget 0
