# 19. A sample gives each row a number that stays, and draws the lowest

Status: accepted, 2026-12-31 (Ezz ruled on the API, #12103).

## Context

A dataset often publishes a part of its rows: 20 questions for each topic, or at most 2 pages of one site. Projects wrote that draw by hand, with a hash column and `row_number()`.

The draw must stay when rows arrive between two releases. scikit-learn, Hugging Face `datasets` and MTEB shuffle with a seed, and a shuffle depends on all rows: with 20 % new rows it replaced 92 of 100 drawn rows. Official statistics give each unit a permanent random number, and TensorFlow Datasets and TFX take a hash of the key. The same test then replaced 17 of 100, each by a new row.

## Decision

`Sample` is a battery ([ADR 0018](./0018-a-battery-makes-a-view-for-a-place-of-the-core-and-the-core-knows-no-battery.md)), `@capricious/datasets/sample`. It takes a view with `_id` and `reason`, and gives the same rows and columns back. A row that is not drawn gets the reason `not_drawn`. A row that has a reason keeps it and takes no place.

```ts
export default new Sample({
  name: 'gold_help_desk_sample',
  from: supportQuestions,
  salt: 'help-desk-sample',
  draw: new StratumSize({ rows: 20, by: ['topic'] }),
});
```

- **The number of a row is a hash of the salt and its `_id`**, so no other row and no other column moves it. elt computes and keeps it, since SQLite has no SHA-256.
- **The size is a strategy**, `Draw`, and a project can write its own.

| `draw`                      | Takes                                            | When rows arrive             |
| --------------------------- | ------------------------------------------------ | ---------------------------- |
| `SampleRate({ share })`     | the rows whose number is below the share         | no drawn row leaves          |
| `SampleSize({ rows })`      | the lowest numbers of all                        | a new row can push a row out |
| `StratumSize({ rows, by })` | the lowest numbers of each stratum, or all of it | a new row can push a row out |

- **A cap is a `StratumSize`**, such as 2 for each site. For a cap and then a total, one sample reads the `rows` of another.
- **Two samples cannot have one salt.** Their numbers would be the same, and a second draw would then favour the large strata, whose lowest numbers are very low. The relation of the numbers has the name of the salt, so elt and the command refuse the second one as a repeated name.

## Consequences

- A count holds for one draw and not for the published dataset: a frozen query stays, so after some releases a site can have more than its cap. A rate holds for both.
- The plain mean over a `StratumSize` sample is no score of all rows. With strata of 900 and 100 rows and 50 from each, a true score of 0.84 read as 0.60. The README says so, and gives the query for the drawn and the total of each stratum. The sample publishes no weight: a feature is a text or a boolean, and no evaluation reads a weight yet.
- The groups view must cover the rows that are not drawn too, or a link through such a row is lost.
- A new size or salt moves the fingerprint of each view that reads the sample, so the release lock shows it.
- SQLite expands a view at each place that names it, and refuses a statement that grows too large. So a query names a sample once.

## Rejected

- **A seeded shuffle.** It repeats only while the rows stay the same.
- **One option `size`, where a number below 1 is a share.** 1 can mean all or one.
- **A default salt.** Two datasets over the same rows would draw the same ones.
- **The name of the sample in the hash.** A new name would draw other rows, whose labels cost money.
- **Fill a short stratum from the others.** It changes the mix with no word about it.
- **Counts in proportion to the strata.** A rate gives nearly that, and needs no totals.
- **A sample that depends on the systems it compares.** That is evaluation.
