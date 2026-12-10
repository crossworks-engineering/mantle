# DocLang schema (test only)

`doclang-0.11.xsd` is the official XSD of the DocLang spec 0.11, unchanged:
`doclang/schemas/0.11/doclang.xsd` of https://github.com/doclang-project/doclang
(the PyPI package `doclang` 0.11.0 ships the same bytes). Copyright the
DocLang Project authors, Apache License 2.0
(https://www.apache.org/licenses/LICENSE-2.0).

Only a test reads it (`packages/files/src/doclang-write.test.ts`): our
writer's output must pass it (`xmllint --schema`). No product code reads it.
The Schematron rules of the same spec are checked in the gate with
`doclang validate --spec-version 0.11` on a workstation.
