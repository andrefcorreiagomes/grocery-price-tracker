# Continente's sitemap, as published

This branch holds only data: `continente-sitemap.tsv`, the list of every
product address Continente's website publishes in its sitemap - one line per
product: number, the date Continente last changed it, address.

Continente's website refuses the project's server since 13 December 2026, so
the list is read from the owner's own computers by
[`deploy/read-continente-sitemap.ps1`](https://github.com/andrefcorreiagomes/grocery-price-tracker/blob/main/deploy/read-continente-sitemap.ps1)
(6 requests, never a product page or a price) and published here. The server
reads it before each nightly to find products it has not seen.

The code lives on the `main` branch.
