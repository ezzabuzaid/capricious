# @capricious/collections

A collection here is a test collection of information retrieval: the documents, the queries and the graded pairs that a search evaluation runs on. This package holds one in memory (`TestCollection`, or `Topics` when no pair is graded yet), reads and writes its files in the layouts of BEIR, of MTEB's Hugging Face datasets and of ranx's `qrels.json` (`BeirLayout`, `MtebLayout`, `JsonQrelsLayout`), makes the depth-k pool of its runs (`DepthPool`), and scores a run on it (`RetrievalEvaluator`). The qrels, the runs and the measures are those of [`@zukhruf/evals/ranking`](https://github.com/JanuaryLabs/zukhruf/tree/main/packages/evals#readme).

```sh
npm install @capricious/collections
```
