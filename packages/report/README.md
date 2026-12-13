# @capricious/report

This package renders the report page of a comparison. `ReportPage` takes the run log of each compared system, the comparison's result and the direction of each measure, and gives a `Page` of `@zukhruf/evals/report`, made of that package's report parts: the verdicts with both runs' means and each run's coverage, each query's score in both runs, the queries that moved most, and the query whose removal moves each measure most. An all-pairs comparison gets one section for each measure.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](../../GLOSSARY.md).

## Use it

```sh
npm install @capricious/report
```

`new ReportPage().page(logs, result, measures)` gives the page. `RunScorecards` of `@zukhruf/evals/ranking` builds each run log from a run file and a scores file, `JsonVerdicts` reads the comparison's result from its verdicts file, and `HtmlRenderer` of `@zukhruf/evals/report` writes the page as HTML. The recipe [Render a report page](./docs/recipes/render-a-report-page.md) gives the full program.

## Errors

| Error       | When                                                                                |
| ----------- | ----------------------------------------------------------------------------------- |
| `TypeError` | The result names a system that has no run log in `logs`. It is a bug of the caller. |

## API

```ts
export class ReportPage {
  page<Answer, C extends Weighted>(
    logs: readonly RunLog<Answer, C>[],
    result: ComparisonResult,
    measures: Readonly<Record<string, { readonly higherIsBetter: boolean }>>,
  ): Page;
}
```

## Documentation

- [Render a report page](./docs/recipes/render-a-report-page.md)
