# Metabase Sample Database (saved API responses)

- **What:** trimmed Metabase API responses for the Sample Database (H2), replayed offline by `platforms/metabase/src/driver.test.ts`. The driver's model must equal `core/src/testing/metabase-sample.ts`.
- **How it was made (2026-10-23):** **hand-written, not captured.** A stand-in server served responses written to the API shapes in [docs/research/platforms/metabase.md](../../../docs/research/platforms/metabase.md), and `scripts/capture-metabase.ts` recorded them. Only four tables (orders, people, products, reviews) are included. The metric, model, segment and question cards are our own; the real Sample Database ships with none.
- **Replace it** with a capture from a real Metabase running the Sample Database: create the cards above, then run `METABASE_API_KEY=… bun scripts/capture-metabase.ts <url> fixtures/metabase/sample-database`. Shapes this file guessed wrong will then fail the test.
- **License:** Apache-2.0, as part of this repository. It contains table and column names of Metabase's sample dataset, but no data.
