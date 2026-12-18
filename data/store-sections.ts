import type { Store } from "../src/lib/stores";

/**
 * Which of each store's sections hold food: the one place this is decided.
 *
 * Every crawl and the food-type classifier read this file, and every crawl
 * compares the sections the store publishes against it (see
 * src/scrapers/crawl/section-watch.ts). A section the file does not mention is
 * left out AND reported, never decided silently.
 *
 * Section names are written as the store writes them. They are compared after
 * removing accents, case and punctuation, so "Laticínios e Ovos", Continente's
 * own slug "laticinios-e-ovos" and Pingo Doce's "Nutricao Desportiva" all
 * match the way they read.
 *
 * Three kinds of top section:
 *
 *   food      every product is kept, except under a `skip` path below
 *   non-food  nothing is kept
 *   mixed     promotions, seasonal and own-brand aisles holding food and
 *             non-food alike, where the section cannot tell them apart. A
 *             product is kept only when its NAME is recognised as a known kind
 *             of food (src/lib/food-types.ts), or begins with a word that only
 *             food begins with (FOOD_NAME, data/classifier-words.ts).
 *
 * Why the mixed rule is "recognised as food" rather than a list of non-food
 * words: measured on 17 October 2026 over Pingo Doce's 814 mixed-aisle
 * products, a 30-word list (fraldas, detergente, champô, ...) caught 79 and
 * missed more than 300 plain non-food items - gift sets, stationery, garden
 * tools, a microwave. The same words OUTSIDE mixed aisles caught real food:
 * "Guardanapo" is a cake, "Vela" a chouriço, "Gelo Total" a brand of
 * croquettes, and creatine and collagen are in protein yogurts.
 *
 * `skip` paths are sub-sections of a food or mixed section that are not food.
 * Counts are live catalogue products on 17 October 2026, and how many of them
 * the classifier had given a food type - mostly wrongly, e.g. "Leite de
 * Limpeza" (a cosmetic) filed as milk.
 */

export type SectionKind = "food" | "non-food" | "mixed";

export interface SkipPath {
  /** "Section/Sub-section[/Sub-sub-section]" */
  path: string;
  why: string;
}

export interface StoreSectionDecisions {
  sections: Record<string, SectionKind>;
  skip: SkipPath[];
  /**
   * Sub-sections of a MIXED section that hold only food: every product there
   * is kept, whatever its name. The name rule of mixed sections was built to
   * sort foods into comparison kinds, not to spot food, and missed a capon, a
   * poularde and 15 ready meals filed on these shelves (15 December 2026,
   * assumption 8.100).
   */
  food?: SkipPath[];
}

export const STORE_SECTIONS: Record<Store, StoreSectionDecisions> = {
  CONTINENTE: {
    sections: {
      Frescos: "food",
      "Laticínios e Ovos": "food",
      Congelados: "food",
      Mercearia: "food",
      "Bebidas e Garrafeira": "food",
      "Bio e Saudável": "food",

      // Continente's layout from 18 October 2026, read from its site menu. Every
      // food shelf now sits under "Supermercado", which the page reader drops
      // (parseCategoryPath, src/scrapers/continente.ts). The "Frescos" level is
      // gone and its shelves are top sections; Frutas + Legumes and Charcutaria
      // + Queijos were merged; "Bio e Saudável" was split up, its sports food
      // moving to "Suplementos e Nutrição". The old names above stay until no
      // stored product carries them.
      "Padaria e Pastelaria": "food",
      Peixaria: "food",
      Talho: "food",
      "Frutas e Legumes": "food",
      "Charcutaria e Queijos": "food",
      "Refeições Práticas": "food",
      // Food only in "Alimentação Desportiva" (protein bars, spreads, oats);
      // the rest is skipped below.
      "Suplementos e Nutrição": "food",
      "Higiene e Cuidado Pessoal": "non-food",
      "Consumíveis": "non-food",
      // New top sections outside "Supermercado", first seen by the test run of
      // 19 October 2026. Beauty and culture are named in the site menu, with
      // sub-sections that are all non-food (perfume, hair, books, toys, ...).
      Beleza: "non-food",
      "Cultura e Lazer": "non-food",
      // Continente's wine shop. "mixed" at first; the full crawl of 19 October
      // 2026 found only wine and spirits there (a whisky and a rum among them,
      // whose names the classifier does not recognise), the same goods as
      // "Bebidas e Garrafeira", so it is decided the same way.
      Garrafeira: "food",
      // Not in the menu and their contents not yet seen, so a product filed here
      // is kept only if its name is recognised as food: two promotional shelves
      // and the flyer search.
      Destaques: "mixed",
      "Sugestões Continente": "mixed",
      "Folhetos Pesquisa": "mixed",
      // The store's search page, listed in its category sitemap from 31 October
      // 2026 with no products of its own; decided like the flyer search.
      Pesquisa: "mixed",

      Limpeza: "non-food",
      // Holds baby food too; baby food is its own piece of work.
      Bebé: "non-food",
      "Beleza e Higiene": "non-food",
      Animais: "non-food",
      "Casa e Jardim": "non-food",
      "Brinquedos e Jogos": "non-food",
      Livros: "non-food",
      Papelaria: "non-food",
      "Desporto e Viagem": "non-food",
      Negócios: "non-food",

      // Promotional and seasonal shelves. A product is filed here as its MAIN
      // section only now and then (46 products, all since delisted, e.g. vodka
      // under "Oportunidades/Verão").
      Marcas: "mixed",
      Novidades: "mixed",
      Oportunidades: "mixed",
      Verão: "mixed",
      "Black Friday": "mixed",
      "Cyber Monday": "mixed",
      "Singles Day": "mixed",
      Campanhas: "mixed",
      Presentes: "mixed",
      // Continente's Christmas shelf, in its category sitemap from the night of
      // 2 November 2026. Decided like Auchan's "natal": its Christmas food is
      // kept, the gifts and decorations beside it are not.
      Natal: "mixed",
    },
    // Counts on 15 December 2026: in the catalogue / rejected as "not
    // recognised as food" before this list. Every one of them is food.
    food: [
      // 0 / 2: a capon and a poularde. Christmas tables and decorations are
      // under "Natal/Decoração de Natal", not here.
      { path: "Natal/Ceia de Natal", why: "Christmas dinner" },
      // 116 / 15: Continente's own ready meals, soups, salgados and desserts
      { path: "Marcas/Marcas Continente/Cozinha Continente", why: "Continente's ready meals" },
      // 0 / 2: plant-based coxinhas and costeletas
      { path: "Marcas/Marcas Continente/Powered by Plants", why: "Continente's plant-based food" },
      // 5 / 1: wines, spirits, sausages and cheeses, under both of its names
      { path: "Oportunidades/Vinhos, Enchidos e Queijos", why: "wine, sausages and cheese" },
      { path: "Oportunidades/Queijos, Enchidos e Vinhos", why: "wine, sausages and cheese" },
    ],
    skip: [
      // 102 products, 10 with a food type (matcha, curcuma, psyllium)
      { path: "Bio e Saudável/Suplementos e Vitaminas", why: "supplements and vitamins" },
      // 3 products, none with a food type
      { path: "Mercearia/Suplementos e Vitaminas", why: "supplements and vitamins" },
      // 70 products, 5 with a food type; whey powders. The rest of Nutrição
      // Desportiva - protein bars, peanut butter, oats - is food and stays.
      { path: "Bio e Saudável/Nutrição Desportiva/Energia e Proteína", why: "protein powders" },
      // The same three kinds of product on Continente's layout of 18 October 2026.
      { path: "Suplementos e Nutrição/Suplementos Alimentares", why: "supplements and vitamins" },
      { path: "Suplementos e Nutrição/Performance Desportiva", why: "protein powders, creatine, energy gels" },
      { path: "Suplementos e Nutrição/Controlo de Peso", why: "weight-control products" },
      // 2 products, both gift boxes for bottles. 20 October 2026.
      { path: "Bebidas e Garrafeira/Vinhos/Acessórios de Vinho", why: "wine accessories, not wine" },
    ],
  },

  PINGO_DOCE: {
    sections: {
      "Frutas e Vegetais": "food",
      Talho: "food",
      Peixaria: "food",
      "Padaria e Pastelaria": "food",
      "Charcutaria e Queijos": "food",
      Ovos: "food",
      "Manteiga, Margarina e Natas": "food",
      "Iogurtes e Sobremesas": "food",
      "Leite e Bebidas Vegetais": "food",
      Congelados: "food",
      "Café, Chá e Achocolatados": "food",
      "Bolachas, Cereais e Guloseimas": "food",
      Mercearia: "food",
      "Águas, Sumos e Refrigerantes": "food",
      "Cervejas e Sidras": "food",
      Espirituosas: "food",
      Vinhos: "food",
      "Take Away": "food",
      "Alternativas Alimentares": "food",

      Limpeza: "non-food",
      "Higiene Pessoal e Beleza": "non-food",
      "Casa e Eletrodomésticos": "non-food",
      "Livraria e Papelaria": "non-food",
      Parafarmácia: "non-food",
      Animais: "non-food",
      // Mixed food and nappies; baby food is its own piece of work.
      "Bebé e Criança": "non-food",
      "Sacos e Sacos de Compras": "non-food",

      Promoções: "mixed",
      "As Nossas Marcas": "mixed",
      "Natal e Ano Novo": "mixed",
      Páscoa: "mixed",
      "Santos Populares": "mixed",
      "Feira do Bebé": "mixed",
      "Master Catalog": "mixed",
    },
    skip: [
      // 36 products, 2 with a food type
      { path: "Alternativas Alimentares/Suplementos", why: "supplements" },
      // 13 products, none with a food type (creatine, electrolytes, collagen).
      // The rest of Nutrição Desportiva - bars, oats, protein yogurts - stays.
      {
        path: "Alternativas Alimentares/Nutricao Desportiva/Suplementos Nutricao Desportiva",
        why: "sports supplements",
      },
      // Pingo Doce's own-brand lines that are not food. 9 + 1 products
      { path: "As Nossas Marcas/Activpet", why: "pet food" },
      { path: "As Nossas Marcas/Kitty", why: "pet food" },
      // 24 + 2 products; 3 had a food type ("Leite de Limpeza" as milk)
      { path: "As Nossas Marcas/Be Beauty", why: "cosmetics" },
      { path: "As Nossas Marcas/Skino", why: "cosmetics" },
      // 19 products; 1 had a food type ("Óleo Corporal para Bebé" as oil)
      { path: "As Nossas Marcas/Cuida Bebe", why: "nappies and baby care" },
      // 16 products
      { path: "As Nossas Marcas/Ultra", why: "cleaning products" },
      // 2 products
      { path: "Congelados/Gelo", why: "ice" },
    ],
    // Every product ever seen on these, read on 18 December 2026, is food; the
    // counts are all seen / those the name rule refused that night.
    food: [
      { path: "Páscoa/Amendoas", why: "Easter sugared almonds" }, // 59 / 36
      { path: "Páscoa/Chocolates e Bombons", why: "Easter chocolates and sweets" }, // 74 / 4
      { path: "Santos Populares/Bebidas", why: "drinks" }, // 5 / 3
      { path: "Santos Populares/Entradas e Aperitivos", why: "snacks and cheese boards" }, // 2 / 2
    ],
  },

  AUCHAN: {
    sections: {
      alimentação: "food",
      "produtos-frescos": "food",
      "bebidas-e-garrafeira": "food",
      congelados: "food",
      "biológicos-e-alternativas": "food",
      // Auchan's local-produce line: 4 products, all fresh vegetables.
      "produtos-locais": "food",
      // Not seen yet; kept in case ice cream moves to the top level.
      gelados: "food",

      tecnologia: "non-food",
      eletrodomésticos: "non-food",
      "viagem,-desporto-e-outdoor": "non-food",
      brinquedos: "non-food",
      animais: "non-food",
      "beleza-e-higiene": "non-food",
      "limpeza-e-cuidados-do-lar": "non-food",
      "papelaria,-livraria-e-experiências": "non-food",
      "casa-e-jardim": "non-food",
      "automóvel-e-bricolage": "non-food",
      // Ordinary biscuits next to nappies; baby food is its own piece of work.
      "o-mundo-do-bebé": "non-food",
      "saúde-e-bem-estar": "non-food",
      serviços: "non-food",
      "roupa,-calçado-e-acessórios": "non-food",

      // Promotional and seasonal shelves: 2 to 23 products each.
      campanhas: "mixed",
      marcas: "mixed",
      "marcas-auchan": "mixed",
      "promoções-clube-auchan": "mixed",
      "feira-do-bebé": "mixed",
      "feira-dos-vinhos": "mixed",
      halloween: "mixed",
      "regresso-às-aulas": "mixed",
      folhetos: "mixed",
      // First seen 18 October 2026, decided by the user the same day: a
      // promotion shelf (8 products, heaters) and Auchan's own ready-meal line
      // (2 products, a pork dish and a trifle).
      "black-friday": "mixed",
      "sabores-auchan": "mixed",
      // First seen 22 October 2026 (2 products, both toys); decided by the
      // user on 23 October: track it, since Christmas food may follow.
      natal: "mixed",
    },
    skip: [
      // 93 products, none with a food type (creatine, pre-workout)
      { path: "biológicos-e-alternativas/nutrição-desportiva/suplementos-desportivos", why: "sports supplements" },
      // 164 products, 5 with a food type; whey powders and mass gainers
      { path: "biológicos-e-alternativas/nutrição-desportiva/proteína", why: "protein powders" },
      // 88 products, none with a food type (energy gels, electrolyte powders)
      {
        path: "biológicos-e-alternativas/nutrição-desportiva/bebidas-desportivas-e-géis-energéticos",
        why: "sports supplements",
      },
      // 3 + 1 products
      { path: "congelados/gelo", why: "ice" },
      { path: "congelados/sacos-térmicos", why: "cool bags" },
    ],
    food: [
      // 2 / 1: a whole rooster and an orange roll, 18 December 2026. Toys and
      // decorations are under "natal/tudo-para-o-seu-natal" and others.
      { path: "natal/ceia-de-natal", why: "Christmas dinner" },
    ],
  },
};
