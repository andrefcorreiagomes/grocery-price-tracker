# Grocery Price Tracker (Portugal)

> **Update, December 2026: Continente is now read through its AI connection.**
> Since 13 December 2026 Continente's website refuses the server that collects
> the prices each night. Continente now offers an official connection for AI
> assistants (an MCP server, at `mcp.continente.pt`), signed in with a
> Continente account, and that is how this project reads Continente's prices
> now. What changed:
>
> - **Prices and stock** come from the connection, one product at a time, at
>   the same pace as before. Stock is the stock of one Lisbon-area shop, since
>   the connection answers for one shop at a time.
> - **New products**: the connection cannot list the catalogue, so the list of
>   product addresses still comes from Continente's public sitemap, read from a
>   personal computer and published on this repository's
>   `continente-sitemap` branch for the server.
> - **Barcodes**: the connection gives none, and barcodes are how Continente
>   and Auchan products are matched. They are read from the product pages of
>   new products only, also from a personal computer.
> - **Pack sizes** are written differently by the connection; the size reader
>   was adapted so a size only changes when the new one is better supported.
>
> Pingo Doce and Auchan are read as before.

Compares the price per kilo and per litre of food at Portugal's three largest
supermarket chains: **Continente**, **Pingo Doce** and **Auchan**. It reads each
chain's online catalogue, works out what kind of food each product is, and
compares the chains like for like.

![Cooking oil compared across the three chains](docs/screenshots/food-page.png)

*One kind of food, cooking oil: the cheapest per litre at each chain, each
chain's own brand, and the same product at two chains. The cheapest oil costs
€1.55 a litre at all three. The same Fula oil costs €1.95 at Continente, on
promotion that week, and €2.79 at Auchan.*

| The list of foods, with a search box | The same page on a phone |
|---|---|
| ![The list of foods, each with its cheapest price per kilo](docs/screenshots/food-list.png) | ![The cooking oil page on a phone](docs/screenshots/food-page-phone.png) |

*The site is in Portuguese, for shoppers in Portugal. Prices from the crawls of
3 and 4 October 2026.*

## Why I built this

A perfect market assumes that every buyer is rational and that everyone has
the same information. In practice that is rarely true. Comparing the price of
the same food across three supermarket chains takes time, and different pack
sizes make it hard to see which is really cheaper. I built this app to make
that information easier to get, so people can make better decisions.

I also wanted to learn to work with AI agents for writing code, and this
project was a way to do that on a real problem.

## How this was built

I am a mathematician, not a software engineer. I designed and directed this
project; the code was written by Claude, Anthropic's AI coding agent, under my
direction.

My part was deciding what the tool should measure and how, setting the rules it
had to follow, and checking its results: questioning numbers that could not be
true, and rejecting conclusions based on too little evidence.

### Rules and skills used

The agent followed these rules in every session:

- **No request to a store without my approval**, including test runs.
- **Nothing committed, pushed or published without my approval.** Changes
  outside the project's files, such as creating a repository, are listed and
  approved first.
- **Count before making a rule about a whole group of products.**
- **Every number explained**: what it counts and where it comes from.
- **Plain language**, so I can judge design decisions without reading code.

A skill is a set of written instructions the agent follows for a repeated
task. This project has one:

- [`run-catalogue-crawls`](.claude/skills/run-catalogue-crawls/SKILL.md): which
  crawl command to use for each store, how long each takes and how it saves,
  and the checks to make before, during and after a crawl. It was written after
  a crawl was started with the wrong command, chosen from its description
  instead of from what it does.

A second skill, `product-discovery`, proposed the hand-picked products the
first version of the site compared. It was retired with them on 21 October
2026, once the site read everything from the daily catalogue.

## At a glance

| | |
|---|---|
| Food products collected | **45,120**: Continente 17,136 · Pingo Doce 9,594 · Auchan 18,390 |
| Products assigned a kind of food | **36,066** (80%), and 6,475 of them a cut or variety (sub-kind) as well |
| Kinds of food defined so far | **252**, in 15 categories, from *alheira* and *farinheira* to *tremoço* and *requeijão*; sweets, desserts and drinks are set aside for now |
| Kinds of food compared on the site | **214**, in 605 comparisons (same cut or variety, sold the same way), each priced at two chains or more, using only products seen by their chain's crawls within the last 14 days |
| Identical products shown on the site | **2,187** groups: 1,827 at two chains and 360 at all three |
| Figures from | the nightly crawls of 22 October 2026; identical products matched again the same day |

Since the previous figures (17 October 2026), the share of products with a
kind fell from 82% to 80%. That fall is corrections, not losses: 363 jams had
been counted as honey and 173 savoury snacks as popcorn, and they now have no
kind until kinds of their own are added.

The identical products rose from 908 groups, all at two chains, to 2,187, 360
of them at all three. Matching had last run on 17 October; it now runs every
night. Before it was turned on, 60 groups were checked against the stores' own
pages, which showed three ways a group went wrong, and each is now refused or
kept off the site (see "What the figures count"). A further 481 groups are
kept for review and not shown.

The list of kinds of food is still being extended, and both counts grow with
it. The database itself is not published.

What the figures count:

- **Products collected**: the products each chain listed online at the most
  recent crawl.
- **Compared at all three chains**: each chain has at least one product of that
  kind with a price and a known size, so a price per kilo or litre exists for
  every chain.
- **Identical products**: the same item, for example the same brand and pack,
  at two or three chains. Continente and Auchan are matched by barcode. Pingo
  Doce publishes no barcodes, so it is matched on brand, pack size and a very
  similar name. A group is shown only when no chain has two products in it that
  a barcode does not prove are one, every barcode in it is known and agrees, and
  no two of its products were refused as a pair: a refused pair could otherwise
  be joined through a third product, matched to each on name.

Prices are kept as a history: a new entry is saved only when a price changes.
The history starts on 19 August 2026.

## Respecting each store's rules

- **robots.txt.** Each website publishes a file saying what automated programs
  may and may not visit, and the three files differ. Continente and Pingo Doce
  forbid automated reading of their product listings; Auchan allows it. So
  Auchan's catalogue is read from its listings in under an hour, while
  Continente's and Pingo Doce's are read one product page at a time from the
  sitemaps they publish, which takes hours. An earlier version used the
  forbidden listings; it was replaced, and the old route is disabled.
- **A slow pace.** At most one request per second to each store. A failed
  request is retried at most twice, with longer waits each time, and a store's
  request to slow down (`Retry-After`) is followed.
- **A name in every request.** Each request introduces the crawler by its own
  name (`grocery-price-tracker/1.0`), not as a web browser, and carries a
  contact address, so a store can reach whoever is running the crawler. The address is not written
  in the code: whoever runs the crawlers puts their own in a private settings
  file (`.env`), and the crawlers refuse to start without one.
- **Public pages, and one official connection.** Pingo Doce and Auchan are read
  from their public pages, with no login. Continente is read through the
  connection it offers to AI assistants, signed in with an ordinary customer
  account (see the update at the top). The prices are online prices, which can
  differ from in-store and loyalty-card prices.
- **Facts only.** Names, brands, prices, sizes, barcodes and the store's own
  category. No photographs, product descriptions or customer reviews are
  collected or shown, and the chains appear by name only, without logos.
- **Checked over time.** The robots.txt files and terms of use were recorded on
  13 August 2026 and checked again on 2, 3 and 4 October 2026. The robots.txt
  files had not changed, and none of the terms of use mentions automated access.

I also looked at the legal position under Portuguese and EU law before
collecting anything. Portugal's copyright code allows text and data mining,
including for commercial purposes, unless the site owner has reserved that
right in a machine-readable form (art. 75.º, n.º 2, al. w) of the CDADC, and
art. 15.º, al. f) of Decreto-Lei 122/2000, both as amended by Decreto-Lei
47/2023). None of the three chains has done so. This is my reading, not legal
advice.

## Problems we solved

1. **"Not sold" and "size unknown" are different.** A chain may show no price
   per kilo for rice because it does not sell rice, or because it sells rice but
   the pack size is unknown. Showing both as an empty cell would tell shoppers
   the chain does not sell rice. So each cell has three possible states (a
   price; *not sold*; *sold, size unknown*), and the pages show them
   differently.

2. **A tin of tuna has two weights.** A tin has a net weight (everything in it)
   and a drained weight (the food only). All three chains calculate their price
   per kilo from the drained weight. The own-brand 120 g tuna tin costs €1.12 at
   all three, so on net weight they tie at €9.33/kg. On drained weight, €1.12
   buys 85 g of fish at Pingo Doce and 78 g at the other two.

3. **Reading a size from a product name.** Each chain writes sizes in its own
   way, and the obvious reading is often wrong:

   | Written as | Obvious reading | Correct reading |
   |---|---|---|
   | `MARISCADA COZIDA UNIDADE 1.200 GR` | 1.2 g | 1,200 g: Portuguese separates thousands with a dot |
   | `AGUA C/ GAS VIMEIRO 6X050L` | six 50-litre bottles | six 0.5 L bottles: centilitres, without the decimal point |
   | `BOLO CAKE DESIGN Nº20 KG` | a 20 kg cake | cake design number 20, sold by the kilo |
   | `Cápsulas de Café Fortissimo Int 10 L'Or` | 10 litres of coffee | no size: *L'Or* is the brand |
   | `ACAFRAO AUCHAN MOIDO 3 DOSES 0.3 G` | perhaps 300 g | 0.3 g of saffron, about €10,000/kg |

   The last row is why the thousands rule applies only to exactly three digits
   after the dot. Each rule is tested on the cases it must change and on the
   cases it must leave alone.

4. **Sorting products into kinds of food.** Each kind of food is defined by the
   words that name it, with exclusions where a word misleads: *pasta* is not
   *pasta de dentes* (toothpaste). Exclusions must be precise. A rule meant to
   separate sweets from chocolate excluded every name containing *caramelo*,
   which removed 285 caramel-filled chocolate bars, until it was changed to
   exclude caramel only when the name does not mention chocolate. I chose rules
   over a trained model because there was no labelled data to train on, and
   because every decision a rule makes can be read and traced back to it.

5. **Shelves that name several foods.** When a product's name does not say what
   it is, the program uses the store's shelf name. Many shelves name several
   foods, such as "Banana, Maçã e Pera", and the program took the first one.
   Across the catalogue this affected 2,271 products, mostly wrongly: bananas
   filed as apples, pasta as rice. Now a shelf decides only when it names one
   food; otherwise the product stays unclassified. Each version of this rule
   was tested on the whole catalogue before being kept.

6. **Checking a fix before applying it.** Some products seemed to contradict
   themselves, for example a kind of food measured by weight but sold in
   litres. An automatic fix was written, and tested before it was applied: it
   would have changed 765 correct products, such as whipped cream, which really
   is sold in 0.25 L packs. It was dropped. These cases are now listed for
   review instead.

7. **Pack price or price per kilo?** For products sold by weight, such as a
   whole chicken, the page shows a price that is already per kilo (`2,49€/kg`)
   next to the weight of one item (`2,95 kg`). Dividing one by the other gave
   €0.84/kg. The program now reads the `/kg` after the price. The rule was
   written from five product pages and tested on them first.

8. **Running out of memory.** The first full Continente crawl stopped after
   2,200 of its 17,292 products because the computer ran out of memory. Each
   product page is about 2 MB. The crawler kept only a few words from each page,
   but because of how JavaScript stores text, keeping those few words also kept
   the whole 2 MB page in memory. Copying the words into new text let each page
   be discarded: the memory kept per product fell from about 2 MB to about
   0.1 KB.

9. **When the store's data is wrong.** Some errors are the store's own: Pingo
   Doce labels a pack of crackers "3.36 Kg". No reading rule can fix that, so
   such products are kept in a short list, each with the store's own text as
   evidence and the date it was checked. They stay out of price-per-kilo
   comparisons but are not deleted, and a check notices when the store changes
   its data so the entry can be reviewed. Deciding that data is wrong is always
   a person's call.

10. **A crawl that finishes is not a crawl that worked.** The first Pingo Doce
    crawl finished normally with less than half the catalogue. So each store's
    crawl now writes a report on itself, ending in OK, WARN
    or FAIL: whether it collected as many products as the store says it has,
    whether a section shrank since the last run, and whether the run stopped
    halfway. A bad crawl never marks products as removed.

## Current limitations

- **Pingo Doce shows no online price** for 2,380 of its 9,594 products: its
  site marks them unavailable ("Indisponível").
- **Some kinds of food are too broad to rank fairly.** *Queijo* (cheese) covers
  everything from a children's fromage frais to a cured Serra da Estrela.
- **Not online yet.** The crawls run by themselves every night on a rented
  server, but the site runs on my computer; it is not public.

## Technical overview

TypeScript throughout: **Next.js 16** for the site, **Prisma 7** with
**SQLite** for storage. Pages are fetched with plain HTTP requests, without a
browser; prices and product details are read from the structured data the
stores include in their pages.

| Where | What |
|---|---|
| `src/scrapers/crawl/` | the catalogue crawler for each chain |
| `src/scrapers/http.ts` | the shared fetcher: pace, retries, `Retry-After` |
| `src/lib/matching.ts` | scoring a possible pair of identical products |
| `src/lib/sizes.ts`, `text.ts`, `barcodes.ts` | reading sizes; comparing names and brands; checking barcodes |
| `data/food-types.ts` | the 252 kinds of food |
| `data/food-tree.ts` | the categories, the sub-kinds (cuts and varieties) and the labels (frozen, tinned, organic…) |
| `data/store-sections.ts` | which of each store's sections hold food, decided in one place |
| `src/lib/comparison.ts` | the comparison rules, including the three cell states |
| `src/app/` | the site's pages (in Portuguese): categories, comparisons, price history, the basket |
| `src/scripts/nightly.ts` | the whole night in one command: crawls, classification, checks, backup, summary |
| `src/scrapers/crawl/*report*.ts` | the reports each crawl writes about itself |
| `src/scripts/verify-*.ts` | the automated checks |
| `src/scripts/discover.ts` | searches the catalogue for a product across the three chains |
| `data/store-errors.ts` | products whose store publishes impossible data, with evidence |
| `.claude/skills/` | the instructions the AI agent follows for repeated tasks |

The site is in Portuguese, since it is meant for shoppers in Portugal.

### Running it

```bash
npm install
cp .env.example .env             # the private settings file, never uploaded
npx prisma migrate dev           # creates the database
npm run verify:nightly           # the automated checks, on a copy of the database; no requests to the stores
npm run dev                      # the site, at http://localhost:3000
npm run discover -- carapau      # find a product in the catalogue (no network)
```

Filling the database means crawling the stores: `npm run nightly` runs the
three crawls (at the same time with `--together`, as the server does), then classification, the checks and a backup
(details in [`docs/operations.md`](docs/operations.md)). Each crawl saves as it
goes, so a run that stops early keeps what it had already collected. These make
real requests to the chains' websites and take about ten hours, so please do
not run them. Whoever does must first put their own email address or web page
in `.env` as `CRAWLER_CONTACT` (see `.env.example`), because every request
names them.
