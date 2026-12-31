/**
 * The food tree: category, kind, sub-kind - and the labels that say how a
 * product is sold.
 *
 *   Carne  >  Frango  >  Peito          label: congelado
 *
 * Decided with the user on 18 October 2026 from a measured draft (the
 * "Food Category Tree" page). The rules:
 *
 *   - A KIND (Frango) is decided by src/lib/food-types.ts from the product's
 *     name, and belongs to exactly one CATEGORY (Carne), listed here.
 *   - A SUB-KIND (Peito) is a cut or a variety, read from the name once the kind
 *     is known. It exists only where the products of a kind differ a lot in
 *     price per kilo along a nameable split, or where a shopper would not swap
 *     one for the other (whole and skimmed milk), and only if at least two
 *     chains sell it.
 *   - A LABEL says how a product is sold - fresh or frozen, tinned, smoked,
 *     dried, organic, lactose-free, gluten-free, porco preto - and applies
 *     across kinds. Comparisons group products with the same sub-kind AND the
 *     same labels, so fresh chicken breast is compared with fresh chicken
 *     breast.
 *
 * Fruit varieties (kinds of apple, pear, grape) are a later level; see the
 * project to-do list.
 *
 * Every rule below is tested against the name with accents removed and in
 * lower case. Sub-kinds are tried in order and the first that matches wins; a
 * product matching none has no sub-kind, which is honest.
 */

export interface Category {
  id: string;
  label: string;
  /** the kinds of food it holds, in the order the site shows them */
  kinds: string[];
}

export const CATEGORIES: Category[] = [
  { id: "fruta", label: "Fruta", kinds: [
    "maca", "pera", "laranja", "clementina", "tangerina", "limao", "banana", "uva", "morango", "framboesa",
    "mirtilo", "cereja", "pessego", "nectarina", "alperce", "ameixa", "kiwi", "manga", "ananas", "abacate",
    "figo", "coco", "papaia", "maracuja", "melao", "melancia",
  ] },
  { id: "legumes", label: "Legumes e verduras", kinds: [
    "batata", "batata-doce", "cebola", "alho", "alho-frances", "tomate", "pepino", "pimento", "cenoura",
    "abobora", "beterraba", "couve", "brocolo", "grelo", "espinafre", "curgete", "beringela", "feijao-verde",
    "ervilha", "cogumelo", "milho", "azeitona", "alface", "rucula", "agriao", "salada-folhas", "quiabo",
    "batata-pre-frita",
  ] },
  { id: "carne", label: "Carne", kinds: [
    "frango", "peru", "pato", "porco", "vitela", "vaca", "borrego", "cabrito", "coelho", "carne-picada",
    "hamburguer", "almondega", "nugget",
  ] },
  { id: "peixe", label: "Peixe e marisco", kinds: [
    // Tinned and fresh fish are one kind each; the label "em lata" keeps them apart.
    "bacalhau", "salmao", "pescada", "atum", "sardinha", "cavala",
    "dourada", "robalo", "carapau", "corvina", "tamboril", "perca", "truta", "linguado", "peixe-espada", "pargo",
    "garoupa", "raia", "red-fish", "safio", "maruca", "pregado", "besugo", "faneca", "sargo", "filete-panado",
    "douradinho", "paloco", "anchova", "camarao", "ameijoa", "mexilhao", "lula", "polvo", "pota", "choco", "sapateira", "berbigao",
    "delicias-do-mar", "caracol", "lagosta", "lavagante",
  ] },
  { id: "charcutaria", label: "Charcutaria", kinds: [
    "fiambre", "presunto", "chourico", "salsicha", "mortadela", "bacon", "paio", "salame", "alheira",
    "farinheira", "linguica", "salpicao", "morcela", "pate", "fuet",
  ] },
  { id: "laticinios", label: "Laticínios e ovos", kinds: [
    "leite", "iogurte", "bifidus", "kefir", "queijo", "requeijao", "manteiga", "nata", "ovo", "bebida-vegetal", "vegurte",
    "leite-condensado", "leite-coco",
  ] },
  { id: "padaria", label: "Padaria", kinds: ["pao", "tortilha", "pao-ralado", "tosta"] },
  { id: "cereais", label: "Arroz, massa e cereais", kinds: ["arroz", "massa", "quinoa", "bulgur", "aveia", "cereais", "farinha", "cuscuz"] },
  { id: "leguminosas", label: "Leguminosas", kinds: ["feijao", "grao", "lentilha", "tremoco", "tofu"] },
  { id: "azeite", label: "Azeite, óleo e vinagre", kinds: ["azeite", "oleo", "vinagre"] },
  { id: "temperos", label: "Temperos e especiarias", kinds: [
    "sal", "acucar", "pimenta", "cominho", "oregao", "gengibre-po", "piri-piri-seco", "caril", "canela", "fermento", "caldo",
    // Fresh herbs, mainly used for seasoning: moved here from vegetables by the
    // user's decision.
    "coentros", "salsa", "hortela", "manjericao", "gengibre",
  ] },
  { id: "molhos", label: "Molhos", kinds: [
    "maionese", "ketchup", "mostarda", "molho-soja", "piri-piri", "pesto", "bechamel", "molho-alho", "barbecue",
    "molho-tomate", "polpa-tomate", "massa-alho",
  ] },
  { id: "frutos-secos", label: "Frutos secos e sementes", kinds: [
    "amendoim", "amendoa", "caju", "noz", "noz-peca", "avela", "pinhao", "castanha", "castanha-brasil", "pistacio", "chia", "girassol", "sesamo",
    "semente-abobora", "linhaca", "canhamo", "arando",
  ] },
  { id: "refeicoes", label: "Refeições prontas e salgados", kinds: [
    "pizza", "lasanha", "refeicao", "sopa", "sopa-instantanea", "salada-pronta", "quiche", "empada", "rissol", "croquete",
    "pastel-bacalhau", "folhado", "sande",
  ] },
  { id: "cafe", label: "Café, chá e água", kinds: ["cafe", "cafe-capsula", "bebida-cereais", "cha-saquetas", "cha", "infusao-saquetas", "infusao", "agua"] },
];

/** Where the set-aside kinds go when they come back. */
export const LATER_CATEGORIES: Record<"sweets" | "drinks", string> = {
  sweets: "Doces e sobremesas",
  drinks: "Bebidas",
};

export interface SubKind {
  id: string;
  label: string;
  match: RegExp;
  /** read when no rule of the kind matches the name: the brand and the store's own shelf */
  elsewhere?: RegExp;
}

const s = (id: string, label: string, match: RegExp, elsewhere?: RegExp): SubKind => ({
  id, label, match, ...(elsewhere && { elsewhere }),
});

/** Fresh fruit sold cut (pieces, cubes, slices, segments), not frozen, tinned, dried or juiced. */
const CUT_FRUIT = /^(?!.*(congelad|calda|\blatas?\b|conserva|desidratad|\bsec[oa]s?\b|liofiliz|sumo|xarope|polpa|pure|compota|doce)).*(cortad|pedaco|\bcubos?\b|fatias|fatiad|rodelas|gomos|palitos)/;

/**
 * The kinds where gluten is normally an ingredient (wheat, barley, rye, or oats
 * milled with them), so that "sem glúten" names a different product; the label
 * "sem-gluten" applies only to these. 28 November 2026.
 */
export const GLUTEN_KINDS = [
  "pao", "tortilha", "pao-ralado", "tosta", "massa", "cereais", "farinha", "aveia", "cuscuz", "bulgur",
  "bolacha", "bolo", "croissant", "tarte", "pastel-nata", "panqueca",
  "pizza", "lasanha", "refeicao", "quiche", "empada", "rissol", "croquete", "pastel-bacalhau", "folhado", "sande", "sopa-instantanea",
  "douradinho", "filete-panado", "delicias-do-mar", "hamburguer", "nugget", "almondega", "salsicha", "alheira", "farinheira",
  "molho-soja", "bechamel", "cerveja", "bebida-cereais",
];

// Plant-based meat substitutes, by the words and brands the three chains use.
// 29 October 2026.
const PLANT = /vegetal|vegetarian|vegan|\bveg\b|veggie|\bveg in\b|\bsoja\b|heura|beyond|seitan|tofu|green cuisine|garden gourmet|alterveg|linda mccartney|revolugreen|vegplanet|vegalia|wheaty|veggis|cem porcento|proteina vegetal/;

// Beef: the same cuts whatever the animal's age.
const BEEF: SubKind[] = [
  s("bifes", "Bifes", /\bbifes?\b|bifinho|escalope/),
  // Shoulder and chuck ("Pá e Acém de Vitelão") are stewing cuts; they were in
  // the loin comparison at half its price. 29 October 2026.
  // A tomahawk is a rib steak on the bone, not loin: Continente's frozen one was
  // in the loin row against Auchan's picanha. The AI trial, 9 November 2026.
  s("pecas", "Lombo, vazia e alcatra", /^(?!.*(\bpa\b|acem)).*(lombo|vazia|alcatra|maminha|picanha|pojadouro|rosbife|entrecote|ribeye|fraldinha)/),
  s("costeleta", "Costeleta e chuleta", /costelet|chuleta|t-?bone|tomahawk/),
  // Boneless stewing cubes ("Jardineira", 12.99-13.49/kg) apart from bone-in
  // beef for boiling (5.95/kg): the AI trial, 9 November 2026. "Picadinho" is
  // diced beef for stewing, not mince.
  s("estufar", "Para estufar", /estufar|guisar|jardineira|\bcubos?\b|acem|\bpa\b|picadinho/),
  s("cozer", "Para cozer", /cozer|cozido/),
  s("picada", "Picada", /picad/),
];

/**
 * The third level. Measured on 18 October 2026: each sub-kind is sold at two
 * or more chains, and its typical price per kilo is given against its kind's
 * (x1.26 = 26% dearer). The figures are in the "Food Category Tree" page.
 */
export const SUB_KINDS: Record<string, SubKind[]> = {
  frango: [
    s("peito", "Peito e bifes", /peito|bifes? de frango|bifinho|lombinho|escalope/), // x1.26
    // Boneless thighs (7.99/kg) against bone-in legs (4.99): the AI trial, 9
    // November 2026.
    s("perna-desossada", "Perna e coxa desossadas", /desossad/),
    s("perna", "Perna e coxa", /perna|coxa|pernil/), // x0.73
    s("asa", "Asa", /\basas?\b|asinha/), // x0.51
    // "Sem miúdos" names a whole (or half) bird without its giblets: "FRANGO
    // METADE SEM MIÚDOS" was read as giblets (found 9 November 2026).
    s("inteiro", "Inteiro", /inteir|frango do campo|campestre|sem miud|\bmetade\b/), // x0.68
    // Feet too: Auchan's "PATAS DE FRANGO LIMPAS" were its cheapest "other
    // chicken". 21 October 2026. Each part apart: livers, necks and gizzards
    // were one row (the AI trial, 9 November 2026).
    s("figado", "Fígados", /figado/),
    s("moela", "Moelas", /moela/),
    s("pescoco", "Pescoços", /pescoc/),
    s("coracao", "Corações", /coracoe|coracao/),
    s("patas", "Patas", /\bpatas?\b/),
    s("miudos", "Miúdos variados", /miud/), // x0.62
  ],
  peru: [
    s("peito", "Peito e bifes", /peito|bife|escalope/), // x1.40
    s("perna", "Perna e coxa", /perna|coxa|perninha|coto/), // x0.56
    s("asa", "Asa", /\basas?\b/), // x0.33
  ],
  // Chops before loin: "Costeletas do Lombo" are chops, and 7 of them were
  // the loin comparison's cheapest. 30 October 2026.
  porco: [
    s("costeleta", "Costeleta", /costelet/), // x0.71
    // The tenderloin apart from the loin; lagartos and the tail are cuts of
    // their own. The AI trial, 9 November 2026.
    s("lombinho", "Lombinho", /lombinho/),
    s("lombo", "Lombo", /lombo/), // x1.14
    // Belly apart from ribs (the owner's yes, 26 November 2026, after the AI
    // review of 16-17 November): 21 and 34 products on 26 November. Belly first:
    // "Entremeada de Porco com Entrecosto" is belly with its ribs.
    s("entremeada", "Entremeada e barriga", /entremeada|barriga/),
    s("entrecosto", "Entrecosto", /entrecosto|costela/), // x0.93
    s("febras", "Febras e bifanas", /febra|bifana|bife/), // x0.86
    s("lagartos", "Lagartos", /lagarto/),
    s("secretos", "Secretos, plumas e presas", /secret|pluma|presa|abanico/), // x2.43
    s("cachaco", "Cachaço e pá", /cachac|\bpa\b|paleta/), // x1.14
    s("rojoes", "Rojões e para estufar", /rojo|\bcubos?\b|estufar|guisar/), // x0.71
    s("rabo", "Rabo", /\brabo\b/),
    s("extremidades", "Pés, orelha e chispe", /\bpes?\b|orelha|chispe|unha|cabeca|toucinho|courato/), // x0.59
  ],
  // Minced veal is sold at Pingo Doce only (18 October 2026).
  vitela: BEEF.filter((k) => k.id !== "picada"),
  vaca: BEEF,
  borrego: [
    s("costeleta", "Costeleta", /costelet/), // x1.24
    s("perna", "Perna", /perna/), // x0.82
    s("estufar", "Para estufar", /estufar|guisar|\bcubos?\b|cozer|\bpa\b/), // x0.82
  ],
  bacalhau: [
    s("lombos", "Lombos", /lombo/), // x1.61
    s("postas", "Postas", /posta/), // x0.83
    s("desfiado", "Desfiado e migas", /desfiad|migas|lascas/), // x0.92
    s("inteiro", "Inteiro", /graud|crescido|especial|corrente|miudo|inteiro|\bkg\b/), // x1.06
  ],
  salmao: [
    s("lombo", "Lombo e filete", /lombo|filete/), // x0.79
    s("posta", "Posta", /posta/), // x0.47
    s("inteiro", "Inteiro", /inteir/), // x0.40
  ],
  pescada: [
    s("filete", "Filete", /filete/), // x1.11
    s("posta", "Posta e medalhão", /posta|medalh|mimo|tranche/), // x1.30
    s("inteira", "Inteira", /inteir|rabo na boca|pescadinha/), // x0.50
  ],
  // One "Couve" put cauliflower, Brussels sprouts, kale and cabbage in one
  // comparison: Auchan's cooked cauliflower jar against Continente's
  // sauerkraut. Varieties from the 77 names on sale, 30 October 2026; a name
  // that says none (a ready meal "com legumes e salsicha") is hidden as "Outros".
  couve: [
    s("flor", "Couve-flor", /\bflor\b/),
    s("bruxelas", "Couve de Bruxelas", /bruxelas/),
    s("kale", "Kale", /\bkale\b/),
    s("chinesa", "Couve chinesa e pak choi", /chinesa|pak ?choi/),
    s("fermentada", "Fermentada (chucrute)", /fermentad|chucrute|salgad/),
    s("roxa", "Couve roxa", /\brox[ao]\b/),
    s("lombarda", "Couve lombarda (saboia)", /lombard|saboia/),
    s("coracao", "Couve coração", /coracao/),
    s("portuguesa", "Couve portuguesa e galega", /portuguesa|penca|galega|caldo verde/),
    s("branca", "Couve branca (repolho)", /branc[ao]|repolho/),
  ],
  camarao: [
    s("miolo", "Miolo", /miolo|descascad/), // x1.40
    s("inteiro", "Inteiro", /./), // x1.00
  ],
  leite: [
    // Prices barely differ, but a shopper does not swap whole milk for skimmed.
    // Auchan abbreviates it "M/GORDO". 21 October 2026.
    s("meio-gordo", "Meio-gordo", /meio.?gordo|\bm ?\/ ?gordo/),
    s("magro", "Magro", /magro|desnatado|\b0%/),
    s("gordo", "Gordo", /\bgordo\b|inteiro/),
  ],
  queijo: [
    // Cottage cheese was Auchan's cheapest fresh cheese, against Portuguese
    // "queijo fresco" at the other two. All three stores sell it. 25 December 2026.
    s("cottage", "Cottage", /cottage/),
    // First: a spread is a spread whichever cheese it is made from ("Creme de
    // Queijo para Barrar Emmental" was the cheapest Emmental, and a goat's
    // cheese spread the cheapest goat's cheese). Not "queijinho" alone, which
    // is any small cheese. 21 October 2026.
    s("barrar", "Para barrar", /barrar|philadelphia|creme/), // x0.85
    // Grated before the cheese it is made of: grated Flamengo was compared with
    // a block of it. A form apart (the user's decision, 29 October 2026).
    s("ralado", "Ralado", /ralad/), // x1.04
    s("flamengo", "Flamengo", /flamengo/), // x0.70
    s("mozzarella", "Mozzarella", /mozzarell|mozarel/), // x0.87
    // Processed cheese made with grana ("FUNDIDO C. GRANA PADANO", Inalpi's
    // "Al Grana Padano" slices) was the cheapest Parmesan. 29 October 2026.
    s("fundido", "Fundido", /fundid|\bal grana\b/),
    // A whole word: the brand Granarolo made a ricotta the cheapest Parmesan.
    s("parmesao", "Parmesão e grana", /parmes|\bgrana\b|parmigiano/), // x1.80
    s("brie", "Brie e camembert", /brie|camembert/), // x1.18
    s("cheddar", "Cheddar", /cheddar/), // x1.27
    s("emmental", "Emmental", /emmental|emental/), // x0.93
    s("gouda", "Gouda", /gouda/), // x1.28
    // Fresh goat's and sheep's cheese go to "Fresco": a fresh sheep's cheese was
    // the cheapest sheep's cheese against a cured one. 29 October 2026.
    // Cow and sheep's milk together is neither: Pingo Doce's "Queijo de Vaca e
    // Ovelha" was in the sheep's cheese row. The AI trial, 9 November 2026.
    // With or without the "e": "QUEIJO FONTE MOURISCA MISTURA VACA OVELHA KG"
    // became the cheapest sheep's cheese once the cheese-and-ham pack left
    // that row (9 November 2026).
    // And a cheese named only "de mistura" (about 90 were hidden in "Outros",
    // 12 November 2026) - not a fresh one (with "Fresco" below), not a board
    // of several cheeses (kept as they are, the owner's decision of 11
    // November), not a flavoured one (pepper, chilli, truffle, herbs).
    s("mistura", "Mistura de leites", /(vaca|ovelha|cabra),? (?:e )?(vaca|ovelha|cabra)\b|^(?!.*(\bfresc|\btabua|\bcesto|\btapas|\bsabores|pimenta|piment|malagueta|picante|trufa|ervas|manjeric|tomilho|azeitona|alho|oregao|especiaria)).*\bmistura\b/),
    s("cabra", "Cabra", /^(?!.*\bfresc).*cabra/), // x1.43
    s("ovelha", "Ovelha", /^(?!.*\bfresc).*(ovelha|serra da estrela|azeitao|evora|nisa|serpa)/), // x1.35
    s("fresco", "Fresco", /fresco/), // x0.70
  ],
  iogurte: [
    s("grego", "Grego", /grego|greek/), // x0.97
    s("liquido", "Líquido", /liquido|beber|bebivel/), // x0.69
    s("natural", "Natural", /natural/), // x1.17
    s("aromas", "Aromas e fruta", /morango|baunilha|frutos|banana|ananas|pessego|aroma|framboesa|manga|limao|coco|cereja|mirtilo/), // x1.26
  ],
  arroz: [
    // Broken rice ("PARTIDO", 1.20/kg) against whole jasmine rice (1.60): the AI
    // trial, 9 November 2026.
    s("partido", "Partido (trinca)", /partid|trinca/),
    s("risotto", "Risotto e arbóreo", /risott|arborio|carnaroli/), // x1.52
    s("basmati", "Basmati", /basmati/), // x1.20
    // Thai jasmine and other fragrant rice were "other rice", beside plain
    // long-grain at a third of the price. 21 October 2026.
    s("aromatico", "Thai e aromático", /\bthai\b|jasmi|perfumad|aromatic/),
    s("vaporizado", "Vaporizado", /vaporizado/), // x0.66
    s("integral", "Integral", /integral/), // x0.72
    // Pingo Doce writes "Arroz Calorino". Before agulha, because Auchan sells
    // a "CAROLINO ... EXTRA LONGO". 21 October 2026.
    s("carolino", "Carolino", /carolino|calorino/), // x0.60
    // Plain long-grain rice ("Arroz Longo", "Branqueado Longo") is agulha in
    // Portugal; it was "other rice" beside sushi rice. 21 October 2026.
    s("agulha", "Agulha", /agulha|\blongo\b/), // x0.62
  ],
  massa: [
    // Noodles, two kinds apart (the owner, 11 November 2026): instant noodles,
    // one portion with its flavour sachet (Koka, Maggi, Indomie, Nissin, "sabor
    // a galinha"), and plain Asian noodles (egg, rice, udon, soba, wok). Food
    // classifications put noodles under pasta, and both stores shelve them
    // with it. Konjac "noodles" and ready noodle dishes are neither.
    s("instantaneo", "Noodles instantâneos", /^(?!.*(konjac|shirataki|zero carbs|cozinha continente|cook it up|orient plaza))(?=.*(noodle|ramen|ramyun|\bsoba\b|yakisoba|mi goreng))(?=.*(sabor|instant|\bcup\b|\bcopo\b|\bpot\b|koka|maggi|indomie|nissin|samyang|nongshim|banzai|kung food|wai wai|x-?press|adria|demae|saucy|fusian|fusion|knorr|naked noodle|ezy cook|cozinha rapida|galinha|frango|camarao|carne|caril|vitela|vegetais|legumes|cogumelos|tomate|queijo|kimchi|picante|chil+i|teriyaki|yakitori|tom yum|agridoce|masala))/),
    // "Massa Espirais Wok Milaneza" is a spiral shape, with the spirals below.
    s("noodles", "Noodles e massa oriental", /^(?!.*(konjac|shirataki|zero carbs|cozinha continente|cook it up|orient plaza|espira|fusilli))(?=.*(noodle|ramen|\budon\b|\bsoba\b|somen|vermicelli|massa chinesa|massa de arroz|\bwok\b|pad thai|bifum))/),
    // Stuffed pasta apart from plain fresh pasta: a fresh tagliatelle was
    // compared with a vegetable ravioli in tomato sauce. 29 October 2026.
    s("recheada", "Recheada", /tortellini|ravioli|recheada|girasoli|tortelloni|cappelletti|agnolotti|panzerotti/),
    // Potato gnocchi, at all three stores, were compared with a fresh tagliatelle. 25 December 2026.
    s("gnocchi", "Gnocchi", /gnocchi/),
    s("fresca", "Fresca", /fresca/), // x1.49 (with the stuffed, before 29 October 2026)
    s("lasanha", "Folhas de lasanha e canelone", /lasanha|canelon|cannelloni/), // x1.00
    s("longa", "Esparguete e massas longas", /esparguete|spaghetti|linguine|tagliatelle|fettuccine|talharim/), // x0.70
    s("espirais", "Espirais e fusilli", /espira|fusilli/), // x0.64
    s("penne", "Penne e macarrão", /penne|macarrao|maccheroni|rigatoni/), // x0.64
    s("sopa", "Massinhas para sopa", /cotovelinh|massinh|letras|estrelinh|pevide|aletria|meada|cabelo de anjo/), // x0.48
  ],
  pao: [
    s("forma", "De forma", /forma|sandwich|toast/), // x0.68
    s("broa", "Broa", /broa/), // x1.96
    s("baguete", "Baguete", /baguet/), // x0.86
    s("hamburguer", "De hambúrguer e cachorro", /hamburg|hot ?dog|cachorro|brioche/), // x1.14
    s("dia", "Do dia", /carcaca|bijou|papo.?seco|cacete|\bbola\b|mistura|rustico|alentejano|centeio/), // x0.68
  ],
  cereais: [
    s("granola", "Granola e muesli", /granola|muesli/), // x1.21
    s("flocos", "Flocos e corn flakes", /floco|corn ?flakes/), // x0.76
    // "Cacau" is chocolate too (28 November 2026): Auchan's "CEREAIS ... RECHEADOS
    // CACAU E AVELÃS" had no sub-kind. Not porridge, Nestum, fitness, protein or
    // "super pequeno-almoço" mixes, which are not children's chocolate cereals.
    s("infantis", "Infantis e com chocolate",
      /chocolate|choco|\bmel\b|crianca|infantil|kids|chocapic|estrelitas|nesquik|^(?!.*(\bpapas?\b|nestum|fitness|protei|pequeno.?almoco)).*\bcacau\b/), // x0.90
  ],
  farinha: [
    s("trigo", "Trigo", /trigo|\bt\d{2,3}\b/), // x0.50
    // Flocão is maize flour in flakes, for Brazilian cuscuz, not the fine maize
    // flour for broa: Auchan's own flocão (3.58/kg) was its own-brand maize flour
    // against Pingo Doce's ordinary one at 1.38 (the owner's yes, 29 November
    // 2026; the private notes' assumption 8.67).
    s("flocao", "Flocão", /flocao|flocad/),
    s("milho", "Milho", /milho|fuba|polenta/), // x0.88
    s("outras", "Outras", /arroz|amendoa|mandioca|alfarroba|grao|aveia|espelta|centeio|coco|sem gluten/), // x1.56
  ],
  azeite: [
    s("virgem-extra", "Virgem extra", /virgem extra|extra virgem|\bve\b/), // x1.07
    s("virgem", "Virgem", /virgem/), // x0.62
    s("azeite", "Azeite", /./), // x0.66
  ],
  acucar: [
    // Not "cana" alone: "Açúcar Branco de Cana" is white; whole cane sugar
    // ("Cana Integral") is brown. 21 October 2026.
    s("amarelo", "Amarelo e mascavado", /amarelo|mascavad|moreno|demerara|integral/), // x0.86
    s("branco", "Branco", /branco|granulado|refinado|\bfino\b|\bpo\b/), // x0.68
  ],
  cafe: [
    // A soluble cappuccino or mocha mix is not soluble coffee. 29 October 2026.
    // Nor a "galão" mix, coffee with milk powder: Nescafé's was Continente's
    // cheapest soluble coffee (the owner's yes, 30 November 2026).
    s("preparado", "Cappuccino e preparados", /cappuc|mocha|latte|3 ?em ?1|com leite|\bgalao\b/),
    s("soluvel", "Solúvel", /soluvel|instant|nescafe/), // x1.48
    s("grao", "Em grão", /\bgrao\b/), // x0.88
    s("moido", "Moído", /moid/), // x0.87
  ],
  // By the machine they fit: a capsule for one is of no use in another, and one
  // row for all made the pads (0.14 EUR each) the cheapest "capsule" at every
  // chain. Measured 31 December 2026, 781 products on sale: the name says the
  // machine for 551, Auchan's shelf or the brand for 31, and the
  // barcode (src/lib/same-barcode.ts) for 90 of Continente's. What nothing says
  // was read on the page or the box (data/kind-reviews.ts, batch 23); a new one
  // that says nothing stays with no sub-kind, so it is not compared.
  // Neo is another capsule than Dolce Gusto's, for other machines; a Dolce Gusto
  // box with a free Neo one ("+ Oferta") is Dolce Gusto. NDG is Dolce Gusto too.
  "cafe-capsula": [
    s("neo", "Para Dolce Gusto Neo", /^(?!.*\+ ?oferta).*\bneo\b/, /neo.dolce.?gusto|dolce.?gusto.neo/),
    s("tassimo", "Para Tassimo", /tassimo/),
    s("dolce-gusto", "Para Dolce Gusto", /dolce ?-?gusto|\bn?dg\b/, /dolce.?gusto|\bdg\b/),
    s("delta-q", "Para Delta Q", /delta ?-?q\b|\bdq\b/, /delta.?q\b/),
    s("nespresso", "Para Nespresso", /nespress?o|\bnsp\b|\bnps\b/, /nespresso/),
    // Systems one chain alone sells: Pingo Doce's machines (Caffitaly capsules),
    // Continente's ("Exclusivo Continente" on the box) and Kaffa's ("SK").
    s("pingo-doce", "Para máquinas Pingo Doce", /maquinas? pingo doce|caffitaly/),
    s("continente", "Para máquinas Continente", /exclusivo continente/),
    s("kaffa", "Para sistema Kaffa", /\bkaffa\b.*\bsk\b/),
    s("senseo", "Pastilhas Senseo", /senseo/),
    s("pastilha", "Pastilhas", /pastilha|\bpads?\b/),
  ],
  agua: [
    s("com-gas", "Com gás", /com gas|\bc ?\/ ?gas\b|gaseificad|frize|\bpedras\b|castelo/), // x1.24
    s("sem-gas", "Sem gás", /./), // x0.50
  ],
  chourico: [
    s("corrente", "Corrente", /corrente/), // x0.49
    // Blood sausage was the cheapest meat chouriço. 21 October 2026.
    // "Chouriço mouro" is a blood chouriço: Pingo Doce's 989964 lists pig's blood
    // among its ingredients (its page, opened 27 November 2026); 11 products, all
    // filed as meat chouriço (28 November 2026).
    s("sangue", "De sangue", /sangue|\bmouro\b|\bchourico negro\b/),
    s("carne", "De carne", /./), // x1.04
  ],
  // Half-fat butter was the cheapest butter at Auchan. Salted and unsalted
  // apart too, as with milk. 21 October 2026.
  manteiga: [
    s("magra", "Magra ou light", /magra|light|\bmeia gordura|reduzid|-\s?\d{2}\s?%/),
    s("sem-sal", "Sem sal", /sem (adicao de )?sal/),
    s("com-sal", "Com sal", /com sal|\bsal\b|salgad/),
  ],
  batata: [
    // Wedges and frozen roasting quarters were "para cozer". 29 October 2026.
    // "Steakhouse" and "Crinckle" are frozen fries (the AI trial, 9 November 2026).
    s("preparada", "Preparada (palitos, cubos, para forno)", /palito|airfryer|forno|\bcubos?\b|rodelas|salteada|gratin|vapor|wedge|gomos|quartos|mccain|mediterr|steak ?house|crinc?kle/), // x2.24
    s("cozer", "Para cozer", /./), // x0.74
  ],
  // By animal, and plant-based apart (the user's decision, 29 October 2026):
  // minced turkey was compared with minced beef, a Beyond Meat sausage with a
  // pork one, fish nuggets with chicken nuggets. A product whose name names no
  // animal stays out of the comparison, as any "Outros" does.
  "carne-picada": [
    s("mista", "Mista", /mist|bovino ?\/ ?suino|porco e (vaca|novilho)/),
    s("bovino", "Bovino", /bovin|vaca|novilh|vitel|angus|carnalentejana|mertolengo|minhota|wagyu/),
    s("porco", "Porco", /porco|suin/),
    s("aves", "Frango e peru", /frango|peru|aves|galinha/),
  ],
  hamburguer: [
    s("vegetal", "Vegetal", PLANT),
    s("mista", "Misto", /mist|bovino ?\/ ?suino/),
    // 100% beef apart from burgers that say less ("60%"): the AI trial, 9
    // November 2026. A name that gives no share stays with "Bovino".
    s("bovino-100", "Bovino 100%", /^(?=.*\b100 ?%)(?=.*(bovin|vaca|novilh|vitel|angus))/),
    s("bovino", "Bovino", /bovin|vaca|novilh|vitel|angus|carnalentejana|mertolengo|minhota|wagyu|acores/),
    s("porco", "Porco", /porco|suin/),
    s("aves", "Frango e peru", /frango|peru|aves|galinha/),
    // Salmon apart from white fish: salmon burgers were against breaded hake.
    s("salmao", "Salmão", /salmao/),
    s("peixe", "Peixe", /atum|peixe|pescada|bacalhau/),
  ],
  almondega: [
    s("vegetal", "Vegetal", PLANT),
    s("peixe", "Peixe", /peixe|atum|pescada|bacalhau|salmao/),
    s("mista", "Mista", /mist|bovino ?\/ ?suino/),
    s("bovino", "Bovino", /bovin|vaca|novilh|vitel|angus|carnalentejana|mertolengo/),
    s("porco", "Porco", /porco|suin/),
    s("aves", "Frango e peru", /frango|peru|aves|galinha/),
  ],
  nugget: [
    s("vegetal", "Vegetal", PLANT),
    s("peixe", "Peixe", /peixe|pescada|salmao|bacalhau|atum/),
    s("aves", "Frango e peru", /frango|peru|galinha/),
  ],
  "bebida-vegetal": [
    s("mista", "Mistura", /(soja|aveia|amendoa|arroz|coco|avela|caju)s?\b.*\b(e|com|\+) ?(soja|aveia|amendoa|arroz|coco|avela|caju)|arroz coco/),
    s("soja", "Soja", /soja/),
    s("aveia", "Aveia", /aveia|oat/),
    s("amendoa", "Amêndoa", /amendoa/),
    s("arroz", "Arroz", /arroz/),
    s("coco", "Coco", /coco/),
    s("avela", "Avelã", /avela/),
  ],
  pate: [
    s("peixe", "De peixe e marisco", /atum|sardinha|cavala|salmao|caranguejo|marisco|bacalhau|polvo|espadilha|anchova|truta|peixe|camarao/),
    s("vegetal", "Vegetal", /vegan|vegetal|cem porcento|veganissim/),
    s("carne", "De carne", /./),
  ],
  // Fish before plant: "Empadão de Pescada e Legumes" was filed as plant-based.
  // 30 October 2026.
  empada: [
    s("peixe", "De peixe", /atum|bacalhau|pescada|peixe|marisco|camarao/),
    s("vegetal", "Vegetal", /vegan|soja|legumes|veggis|vegetal/),
    s("aves", "De frango, galinha e pato", /galinha|frango|pato|peru/),
    s("carne", "De carne", /./),
  ],
  // Clams by species, and shelled clam meat apart from clams in the shell (the
  // owner's yes, 30 November 2026): Continente's only fresh clams, Japanese at
  // 24.99/kg, were compared with the other chains' white clams at 13-14. The
  // Vietnamese before the white: Pingo Doce sells a "Vietnamita Branca".
  ameijoa: [
    s("miolo", "Miolo (sem casca)", /miolo/),
    s("vietnamita", "Vietnamita", /vietnam/),
    s("japonesa", "Japonesa", /japones/),
    s("macha", "Macha", /\bmacha\b/),
    s("vermelha", "Vermelha", /vermelh/),
    s("branca", "Branca", /branca/),
    s("ameijoa", "Amêijoa", /./),
  ],
  // By filling, as empadas (the owner's yes, 30 November 2026): the frozen
  // own-brand row put Auchan's suckling-pig rissoles against Pingo Doce's hake
  // ones. On 29 November: 18 meat, 15 fish or seafood, 2 mushroom.
  rissol: [
    s("peixe", "De peixe e marisco", /atum|bacalhau|pescada|peixe|marisco|camarao|ameijoa|berbigao|sapateira|polvo|lula|choco|gamba|salmao/),
    s("vegetal", "Vegetal", /vegan|soja|legumes|veggis|vegetal|cogumelo/),
    s("carne", "De carne", /./),
  ],
  // Forms of one spice, compared apart (the user's decision, 29 October 2026):
  // cinnamon sticks against ground cinnamon were 2.7 times apart, whole chilli
  // pods against ground 5 times. A pepper grinder holds whole peppercorns.
  canela: [s("pau", "Em pau", /\bpau\b/), s("moida", "Moída", /./)],
  "piri-piri-seco": [s("inteiro", "Em vagem ou inteiro", /vagem|inteir/), s("moido", "Moído", /./)],
  pimenta: [s("grao", "Em grão ou com moinho", /\bgrao\b|moinho/), s("moida", "Moída", /./)],
  // Baker's yeast and baking powder are both "fermento" and never swapped: yeast
  // was in the own-brand row against baking powder at a third of its price.
  // 29 October 2026.
  fermento: [
    // Fermipan is a brand of dry baker's yeast: Auchan's "FERMENTO FERMIPAN 44G"
    // was compared with baking powder (28 November 2026).
    s("padeiro", "De padeiro", /padeiro|levedura|fermento biologico|fermipan/),
    s("po", "Em pó", /./),
  ],
  feijao: [
    // Butter beans are their own bean, not red ones. 21 October 2026.
    s("manteiga", "Manteiga", /manteiga/),
    // Catarino is a bean of its own, not a red kidney bean (the AI trial, 9
    // November 2026).
    s("catarino", "Catarino", /catarino/),
    s("encarnado", "Encarnado", /encarnado|vermelho/),
    s("branco", "Branco", /branco/),
    s("frade", "Frade", /frade/),
    s("preto", "Preto", /preto/),
  ],
  // The AI trial of 9 November 2026: kinds that had no sub-kinds, split where a
  // shopper would not swap one for the other. Each ends with a rule taking every
  // other product, so nothing that was compared before becomes "Outros".
  banana: [
    s("madeira", "Banana da Madeira", /madeira/), // Auchan's at 3.19/kg against ordinary at 1.19
    // Auchan's red banana (7.99/kg) was its own-brand banana against ordinary
    // ones at 1.19, 6.71 times (the owner's yes, 29 November 2026).
    s("vermelha", "Banana vermelha", /vermelh/),
    s("banana", "Banana", /./),
  ],
  // Oils by plant (the owner's yes, 30 November 2026): the organic row put
  // Auchan's linseed oil at 15.96/l against coconut oil. On 30 November: 31
  // "óleo alimentar", 22 coconut, 8 sunflower, 6 sesame, 3 linseed, 2 frying,
  // 1 palm, 1 pequi. "Outros" (palm, pequi) is a catch-all, not shown.
  oleo: [
    s("coco", "Coco", /\bcoco\b/),
    s("sesamo", "Sésamo", /sesamo/),
    s("linhaca", "Linhaça", /linhaca/),
    s("outros", "Outros", /palma|pequi|abacate|\bnoz\b|\buva\b|\barroz\b/),
    s("alimentar", "Alimentar e girassol", /./),
  ],
  // Cut fruit apart from whole (the owner's yes, 30 November 2026): Auchan's
  // only fresh strawberry, "CORTADO EM PEDAÇOS" at 11.99/kg, was compared with
  // whole punnets at 8.98. Not frozen, tinned, dried or juiced fruit, which
  // their own labels keep apart and which is nearly always in pieces; not a
  // half, still sold with its rind.
  morango: [s("cortado", "Cortado", CUT_FRUIT), s("morango", "Morango", /./)],
  // Cranberries are normally sold dried; Auchan's fresh ones ("ARANDO FRESCO
  // 250 G") apart (30 November 2026).
  arando: [s("fresco", "Fresco", /\bfresc[oa]s?\b/), s("arando", "Arandos", /./)],
  ananas: [s("cortado", "Cortado", CUT_FRUIT), s("ananas", "Ananás", /./)],
  melao: [s("cortado", "Cortado", CUT_FRUIT), s("melao", "Melão", /./)],
  // Watermelon and kiwi too (assumption 8.83, 24 December 2026): Auchan's cut
  // watermelon, 5.89 and 5.99 EUR/kg, was compared with whole ones.
  melancia: [s("cortado", "Cortado", CUT_FRUIT), s("melancia", "Melancia", /./)],
  kiwi: [s("cortado", "Cortado", CUT_FRUIT), s("kiwi", "Kiwi", /./)],
  papaia: [s("cortado", "Cortado", CUT_FRUIT), s("papaia", "Papaia", /./)],
  manga: [s("cortado", "Cortado", CUT_FRUIT), s("manga", "Manga", /./)],
  coco: [
    s("cortado", "Cortado", /cortad|pedaco|\bcubos?\b|metade/), // 100 g of pieces at 11.90/kg against whole at 2.99
    // "Coco Seco" is the whole mature brown coconut, not dried coconut, and was
    // labelled dried beside dried coconut strips at 24-55/kg; the young "Coco
    // Fresco" is a different fruit (the owner's yes, 30 November 2026;
    // assumption 8.79).
    s("seco", "Coco seco (maduro)", /\bcocos? secos?\b/),
    s("coco", "Coco", /./),
  ],
  pimento: [
    s("padrao", "Pimento padrón", /padrao|padron/),
    s("pimento", "Pimento", /./),
  ],
  // Yerba mate (chimarrão, tereré) apart from tea: a 1 kg bag of chimarrão at
  // 5.99 EUR was the cheapest "tea" (the odd-price check, 12 November 2026).
  cha: [
    s("mate", "Erva-mate (chimarrão, tereré)", /\b(erva[- ]?)?mate\b|\bmatte\b|chimarrao|terere/),
    s("cha", "Chá", /./),
  ],
  "cha-saquetas": [
    s("mate", "Erva-mate (chimarrão, tereré)", /\b(erva[- ]?)?mate\b|\bmatte\b|chimarrao|terere/),
    s("cha", "Chá", /./),
  ],
  maionese: [
    s("light", "Light", /light|\bleve\b|magra|reduzid/),
    // Flavoured ones apart (the trial's follow-ups, 9 November 2026): once the
    // light ones left, the own-brand row compared Continente's spicy one with
    // Pingo Doce's low-salt one with thyme. Words from the 103 names on sale.
    s("sabores", "Com sabores", /alho|cebola|trufa|picante|chilli|malagueta|sriracha|wasabi|coentro|manjeric|tomilho|ervas|alga|batata|lima|limao|mostarda|caril|chipotle|abacate/),
    s("maionese", "Maionese", /./),
  ],
  pargo: [
    s("mulato", "Pargo mulato", /mulato/), // 6.99/kg, another fish, against "Pargo Legítimo" at 19.99
    s("pargo", "Pargo", /./),
  ],
  "peixe-espada": [
    s("branco", "Branco", /branco/),
    s("preto", "Preto", /./),
  ],
  // Blue jack mackerel (Trachurus picturatus, "Nome Científico JAA" on Pingo
  // Doce's page) is another species than the ordinary one (Trachurus
  // trachurus): Pingo Doce's at 2.99/kg was its cheapest fresh mackerel against
  // its ordinary one at 4.99 (the owner's yes, 29 November 2026).
  carapau: [
    s("negrao", "Carapau negrão", /negrao/),
    s("carapau", "Carapau", /./),
  ],
  tamboril: [
    s("lombo", "Lombos e caudas", /lombo|cauda/),
    s("cubos", "Cubos", /\bcubos?\b/),
    s("posta", "Postas", /posta/),
    s("tamboril", "Tamboril", /./),
  ],
  lasanha: [
    s("peixe", "De peixe", /salmao|bacalhau|atum|peixe|marisco|camarao/),
    // "Vegetais" and "veggie" too: Continente's and Pingo Doce's "Lasanha de
    // Vegetais" and Auchan's "LASANHA AUCHAN VEGGIE" were meat lasagnas (28
    // November 2026; "vegetal" does not match "vegetais").
    // "Primavera" and "queijo" too, unless a meat is named (the owner's yes, 29
    // November 2026): Auchan's "LASANHA GIOVANNI PRIMAVERA" carries the barcode
    // of Rana's vegetable and hummus lasagna; Continente's "Lasanha de Queijo"
    // has no ingredient list on its page (the private notes, 8.62 and 8.63).
    s("vegetal", "Vegetariana", /vegetal|vegetais|vegetarian|vegan|veggie|legumes|espinafre|ricot|beringela|cogumelo|^(?!.*(bolonhes|carne|frango|vitela|porco|novilho|peru|fiambre|presunto|bacon|chourico|barbecue)).*(primavera|queijo)/),
    s("carne", "De carne", /./),
  ],
  fiambre: [
    s("aves", "De peru ou frango", /peru|frango|aves|galinha/),
    s("porco", "De porco", /./),
  ],
  lula: [
    s("recheada", "Recheadas", /rechead/),
    s("lula", "Lula", /./),
  ],
};

/**
 * Catch-alls: a whole kind, or a sub-kind, whose products are too unlike to
 * compare - a "cheapest" among them answers nothing. Hidden from the site like
 * "Outros" (the user's decision, 29 October 2026: flour "Outras" put oat flour
 * against almond flour, almost 8 times dearer, and "Refeição pronta" a
 * tabbouleh against breaded chicken). To be split into real types later.
 */
export const CATCH_ALL_KINDS = new Set(["refeicao", "salada-pronta"]);
export const CATCH_ALL_SUB_KINDS: Record<string, string[]> = { farinha: ["outras"], oleo: ["outros"] };

/**
 * Forms of one food that are compared apart but are still the same food, so a
 * page can also say which is cheapest per kilo in ANY form (the user's
 * decision, 29 October 2026): the labels that are only a form, and the kinds
 * whose sub-kinds are only forms.
 */
export const FORM_LABELS = new Set(["fatiado", "filete", "peca", "com-osso", "cubos", "posta", "casca", "cozido", "empadao", "empanada", "temperado", "ripado"]);
export const FORM_SUB_KIND_KINDS = new Set(["canela", "piri-piri-seco", "pimenta"]);

export interface Label {
  id: string;
  label: string;
  match: RegExp;
  /** also applies when the store's own shelf matches this */
  shelf?: RegExp;
  /** limited to these categories; everywhere when absent */
  categories?: string[];
  /** or to these kinds */
  kinds?: string[];
  /** never when the name matches this */
  unless?: RegExp;
  /** never for these kinds */
  notKinds?: string[];
}

/**
 * How a product is sold. A product can carry several ("congelado" and "bio").
 * Comparisons will keep products with different labels apart (step 2).
 */
export const LABELS: Label[] = [
  // The shelf too: a frozen bag's name often does not say so ("Espinafres em
  // Folha Continente", Auchan's "ERVILHAS EXTRAFINAS 1KG"), and those were
  // the cheapest FRESH spinach, peas and green beans. 21 October 2026.
  // Not "descongelado": thawed fish and seafood are sold chilled at the counter,
  // and were in the frozen rows (18 products, assumption 5.8). They get their
  // own label, compared only with other thawed products (the owner's decision,
  // 26 November 2026), whatever shelf they sit on.
  { id: "congelado", label: "Congelado", match: /(?<!des)congelad/, shelf: /congelad/, unless: /descongelad/ },
  { id: "descongelado", label: "Descongelado", match: /descongelad/ },
  {
    id: "lata", label: "Em lata ou frasco",
    // In fish, "em azeite" and a drained weight "120 (84) G" mean a tin; in
    // pulses and vegetables, "cozido" means the cooked jar rather than dried.
    // Fruit "em calda" (in syrup) is tinned: Pingo Doce's tinned peaches were
    // its cheapest fresh peach. 21 October 2026.
    // "Em sumo" and "caldo de sumo" too: Continente's "Pedaços de Ananás em
    // Caldo de Sumo Natural", a 565 g tin, was in the fresh pineapple row (30
    // November 2026).
    match: /\blatas?\b|conserva|\bfrasco\b|\bem (azeite|oleo|agua|tomate|molho|escabeche|calda|sumo)\b|caldo de sumo|ao natural|\(\d+\)/,
    // Whatever a chain files under its tinned-goods shelf is tinned, though
    // the name may not say so ("Atum Posta Natural"). 18 October 2026. Not
    // Auchan's "conservas/vegetais-secos", which is DRY pulses: a 1 kg bag of
    // lentils was in the tinned comparison. 29 October 2026.
    shelf: /conserva(?!.*\bsecos?\b)(?!.*-secos)/,
    categories: ["peixe", "legumes", "leguminosas", "fruta", "charcutaria"],
    // Garlic in a jar is the dried spice ("Alho Moído em Frasco"), labelled
    // dried instead (30 November 2026: 11 of 11 garlic jars on sale). Onion too.
    notKinds: ["alho", "cebola"],
  },
  {
    // Packed olives and lupin seeds are always in brine. Continente files them
    // with its fruit, not its tins, so its olives were in a row of their own,
    // never beside Auchan's and Pingo Doce's, the same barcodes included (24
    // December 2026). Loose ones, sold by the kilo at the counter, stay apart.
    id: "lata", label: "Em lata ou frasco", match: /./, unless: /\bkg\b|\bgranel\b/, kinds: ["azeitona", "tremoco"],
  },
  {
    // "Cozido" means the cooked jar only for vegetables and pulses. Cooked
    // seafood from the fish counter ("Mexilhão Cozido Refrigerado", "Miolo de
    // Camarão Cozido Embalado", "POLVO COZIDO METADE") is not tinned, and was
    // compared with tins. 29 October 2026.
    id: "lata", label: "Em lata ou frasco", match: /\bcozid[oa]s?\b/, categories: ["legumes", "leguminosas"],
    // Cooked beetroot is sold vacuum-packed, not in a jar: Continente's and Pingo
    // Doce's were in the jarred row against Auchan's real jar (the AI trial, 9
    // November 2026). A jar of it still says so ("330(220)G", "frasco").
    notKinds: ["beterraba"],
  },
  {
    // Tinned fish names say more ways than other tins: "Filetes Cavala Óleo
    // Vegetal", "em Mostarda", "Picante", "com Alho". These words mean a tin
    // only for fish - "alho" is garlic in a vegetable. 17 October 2026.
    id: "lata", label: "Em lata ou frasco",
    match: /\bazeite\b|\boleo\b|\btomate\b|\bmolho\b|mostarda|piri.?piri|\blimao\b|picante|malagueta|\bcaril\b|\balho\b/,
    categories: ["peixe"],
    // Not breaded, frozen or fresh fish: "Filetes de Pescada com Salsa e Alho"
    // and a lemon breaded fillet were filed as tinned - the first a breaded
    // fillet whose name does not say so, hence the kinds too. 21 October 2026.
    unless: /panad|congelad|fresc/,
    notKinds: ["filete-panado", "douradinho", "delicias-do-mar"],
  },
  {
    // Peeled or crushed tomatoes are tinned; a fresh tomato is never "pelado".
    // Pingo Doce's and Auchan's tinned tomatoes were their cheapest fresh
    // tomatoes. 21 October 2026.
    id: "lata", label: "Em lata ou frasco", match: /\bpelad[oa]s?\b|triturad|em pedacos/, kinds: ["tomate"],
  },
  // At the start of a word: "perfumado" (Thai fragrant rice) is not smoked.
  // 21 October 2026.
  // Not bacon (the owner's yes, 28 November 2026): nearly all bacon is smoked,
  // and only the names say so unevenly - Continente in 16 of 29, Auchan in 2 of
  // 26 - so the label split the same product by how a store writes its names.
  { id: "fumado", label: "Fumado", match: /\b(de)?fumad/, notKinds: ["bacon"] },
  // Not "frutos secos" (nuts), which names a whole aisle.
  // Not garlic: "Alho Seco" is ordinary cured garlic bulbs, which the rule
  // showed as dried while the ground powder sat in the plain row (the owner's
  // yes, 30 November 2026; the private notes' assumption 8.75). Garlic's own
  // rule is below.
  // Nor coconut ("Coco Seco" is the whole mature coconut; its own rule below)
  // nor the "Papo Seco" bread roll, which sat alone in a dried row (the owner's
  // yes, 30 November 2026; assumption 8.79).
  // Nor cranberries, normally sold dried: "ARANDOS SECOS" and "Bagas de Arando"
  // are the same product (30 November 2026).
  // Nor beans, chickpeas and lentils: every one that is not in a tin or frozen is
  // dry, and only Pingo Doce and some of Auchan's names say so, which kept
  // Continente's dry beans out of the row (24 December 2026: of 58 unlabelled ones
  // on sale, 57 were dry bags and one a ready dish). Nor oregano, sold dried by
  // all three; 3 names of 24 say it. "Fruto seco" is a nut, like "frutos secos".
  { id: "seco", label: "Seco ou desidratado", match: /(?<!frutos? )\bsec[oa]s?\b|desidratad/, notKinds: ["alho", "coco", "arando", "feijao", "grao", "lentilha", "oregao"], unless: /\bpapos? secos?\b/ },
  // Dried coconut: strips, slices, dehydrated, freeze-dried.
  { id: "seco", label: "Seco ou desidratado", match: /desidratad|liofiliz|\btiras\b|laminad|flocos/, kinds: ["coco"] },
  // Garlic sold as a spice: ground, granulated, powder, sliced, in a grinder,
  // smoked, a spice brand, or any garlic in a jar or sachet (29 November 2026:
  // all 29 such names on sale were spice jars and sachets of 25-95 g, at 13-96
  // EUR/kg; bulbs 4.99-6.69). Frozen minced garlic ("ALHO AUCHAN PICADO 250G")
  // names none of these and stays frozen.
  { id: "seco", label: "Seco ou desidratado", match: /moid|granulad|\bem po\b|laminad|moinho|triturad|\bfumad|margao|espiga|essentia|\bfrasco\b|\bsaquetas?\b|desidratad/, unless: /congelad/, kinds: ["alho"] },
  // Forms compared apart (the user's decision, 29 October 2026): a whole 8.5 kg
  // ham leg was the cheapest ham against 200 g of slices; sardine fillets
  // against whole sardines. Each page adds one line with the cheapest per kilo
  // in any form (FORM_LABELS below).
  { id: "fatiado", label: "Fatiado", match: /fatia|fatiad|laminad/, kinds: ["presunto", "queijo", "chourico", "paio", "salame"] },
  { id: "filete", label: "Filetes", match: /filete/, kinds: ["sardinha", "carapau", "cavala", "dourada", "robalo", "truta", "corvina", "red-fish", "linguado"] },
  // Shredded cabbage, ready for the pot: Continente's "Couve Ripada para Caldo
  // Verde" (400 g, 4.38 EUR/kg) was compared with whole Portuguese cabbage at
  // 1.99 (the owner's approval of the trial's follow-ups, 9 November 2026).
  // "Caldo verde" alone is the shredded cabbage sold for that soup.
  { id: "ripado", label: "Ripada ou cortada", match: /ripad|caldo verde|cortad|\btiras\b/, kinds: ["couve"] },
  // Scabbardfish steaks against the whole fish (the AI trial, 9 November 2026).
  { id: "posta", label: "Postas", match: /\bpostas?\b/, kinds: ["peixe-espada"] },
  // A whole or half ham leg, or a piece of one, is a third form beside slices
  // and packets: an 8.5 kg leg with the bone was the cheapest Iberian ham.
  // A whole leg on the bone apart from boneless pieces and quarters: Continente's
  // whole "com Osso" at 9.99/kg against Auchan's quarters at 18.74 (the AI
  // trial, 9 November 2026). Diced ham and chouriço apart too.
  { id: "com-osso", label: "Inteiro ou meio, com osso", match: /inteir|com osso|meio presunto/, kinds: ["presunto"] },
  { id: "peca", label: "Em peça", match: /\bpeca\b|quartos|tabua|desossad/, unless: /inteir|com osso|meio presunto/, kinds: ["presunto"] },
  // Onion sold as a spice, as garlic above: 30 g of dried onion in a jar was in
  // the tinned onions. 24 December 2026.
  { id: "seco", label: "Seco ou desidratado", match: /margao|\bfrasco\b|\bem po\b/, unless: /congelad/, kinds: ["cebola"] },
  { id: "cubos", label: "Em cubos", match: /\bcubos?\b|\bdados\b/, kinds: ["presunto", "chourico"] },
  // Plant-based sausages, mortadella and the like apart from meat ones, in the
  // kinds with no animal split. 29 October 2026.
  { id: "vegetal", label: "Vegetal", match: PLANT, categories: ["charcutaria"] },
  // Desiccated coconut strips and flakes against fresh coconut pieces. 29 October 2026.
  { id: "seco", label: "Seco ou desidratado", match: /ralad|\btiras\b|\bflocos?\b/, kinds: ["coco"] },
  // Dried herbs in a jar or sachet (5-15 g, Margão and the stores' own) apart
  // from fresh ones: Continente's dried basil, 12 g at 65.83 EUR/kg, was in the
  // basil row with fresh basil (the odd-price check, 12 November 2026: 12 of
  // 25 parsley products, 8 of 14 basil, 3 of 17 coriander were dried).
  { id: "seco", label: "Seco ou desidratado", match: /margao|\bem folhas?\b|\bfolhas?\b.*\b(frasco|saquetas?)\b|\bfrasco\b|\bsaquetas?\b|desidratad/, unless: /fresc/,
    kinds: ["coentros", "salsa", "manjericao", "hortela", "cebolinho", "aneto", "alecrim", "tomilho", "salva", "estragao"] },
  // Freeze-dried fruit (Continente's "Liofilizado Summmer", 11 g) apart from fresh.
  // And any fruit on a chain's dried-fruit shelf: 14 had no dried label on 30
  // November 2026 - Pingo Doce's "Ananás Pedaços" and "Abacaxi Soft", raisins
  // ("Uva Passa"), dried apricots and prunes, Frubis freeze-dried strawberry
  // and apple - and sat in the fresh rows (the owner's yes to keeping forms of
  // fruit apart, 30 November 2026).
  { id: "seco", label: "Seco ou desidratado", match: /liofiliz|\bpassas?\b/, shelf: /desidratad|frutos.secos|\bpassas\b/, categories: ["fruta"] },
  // Fresh cod is not the salted dried "bacalhau" Portugal means: "BACALHAU
  // FRESCO KG" at 5.99 was the cheapest whole salted cod. 29 October 2026.
  { id: "fresco", label: "Fresco (não salgado)", match: /\bfresco\b/, kinds: ["bacalhau"] },
  // More forms, 30 October 2026. Nuts in the shell against kernels: hazelnuts
  // in the shell at 9.97/kg against kernels at 20-21/kg (part of the weight is
  // shell). Measured: 21 names say "com casca"; a kernel says "miolo" or nothing.
  { id: "casca", label: "Com casca", match: /\bcom casca\b|\bc ?\/ ?casca\b/, kinds: ["amendoa", "amendoim", "avela", "noz", "pistacio", "pinhao", "semente-abobora"] },
  // Cooked shellfish against raw: "Lavagante Cozido" against a live Canadian
  // lobster. Not "sapateira": nearly every crab is sold cooked, and Auchan's
  // and Pingo Doce's names often do not say so (13 names, 30 October 2026).
  // Cooked beetroot (vacuum-packed) apart from raw too, now that it is no longer
  // filed as a jar (9 November 2026).
  { id: "cozido", label: "Cozido", match: /\bcozid[oa]s?\b/, kinds: ["camarao", "lavagante", "lagosta", "mexilhao", "polvo", "pota", "beterraba"] },
  // A family pie, a pasty and a small pie: Riberalves' 300 g cod "empadão"
  // against Auchan's mini tuna "empanadas", 4.5 times apart.
  { id: "empadao", label: "Empadão", match: /\bempadao\b/, kinds: ["empada"] },
  { id: "empanada", label: "Empanada", match: /\bempanadas?\b/, kinds: ["empada"] },
  // Seasoned or marinated meat against plain: seasoned black-pork ribs were
  // Continente's cheapest against plain ones. 22 meat names say so.
  { id: "temperado", label: "Temperado", match: /temperad|marinad/, categories: ["carne"] },
  { id: "bio", label: "Biológico", match: /\bbio\b|biologic/ },
  // Pingo Doce sells its lactose-free milk as "... Livre" - but "Ovos de Ar
  // Livre" are free-range eggs. 21 October 2026.
  { id: "sem-lactose", label: "Sem lactose", match: /sem lactose|\bs ?\/ ?lactose|\b0 ?% lactose|lactose free|(?<!\bar )\blivre\b/, categories: ["laticinios"] },
  // Gluten-free only where gluten is normally an ingredient (the owner's yes, 28
  // November 2026): a gluten-free loaf is another product, a gluten-free ketchup
  // is ordinary ketchup, and the label split it from ketchup that never had any.
  // Measured on the 28 November data, products on sale: 628 in 63 kinds carried
  // it; it stays on 440 in 29 (435 in these kinds, 5 oat drinks). Oat drinks only
  // among plant drinks: oats are often grown and milled with wheat, soy and
  // almond never hold gluten.
  { id: "sem-gluten", label: "Sem glúten", match: /sem gluten|\bs ?\/ ?gluten|gluten free/, kinds: GLUTEN_KINDS },
  { id: "sem-gluten", label: "Sem glúten", match: /aveia.*(sem gluten|gluten free)|(sem gluten|gluten free).*aveia/, kinds: ["bebida-vegetal"] },
  {
    // The Iberian black pig (Alentejano in Portugal, Ibérico in Spain): the same
    // cut costs 1.9 to 4 times more. Measured 18 October 2026.
    id: "porco-preto", label: "Porco preto",
    match: /porco preto|iberic|alentejan|bolota|montanheira|pata negra/,
    kinds: ["porco", "presunto", "chourico", "paio", "farinheira", "linguica", "salpicao", "fiambre", "salame", "morcela", "bacon", "alheira"],
  },
  // Forms the AI review found compared together (16-18 November 2026), each
  // split off with the owner's yes of 26 November 2026; product counts of the
  // 26 November data. Listed in the private notes, simplifications.md.
  // Shredded pollock (9, often desalted, sold to replace bacalhau) apart from
  // fillets and loins (12): reported six times.
  { id: "desfiado", label: "Desfiado", match: /desfiad|\bmigas\b/, kinds: ["paloco"] },
  // Wholegrain mustard (9) apart from smooth: Pingo Doce's own brand was its
  // wholegrain one, 1.88 times the others.
  { id: "graos", label: "Com grãos ou à antiga", match: /\bgraos?\b|\bgrao\b|antiga|ancienne/, kinds: ["mostarda"] },
  // Light coconut milk (11) apart from full-fat: Auchan's 6% light was the
  // organic row's cheapest against full-fat.
  { id: "light", label: "Light", match: /\blight\b/, kinds: ["leite-coco"] },
  // Salmon fish fingers (7) apart from white fish ones.
  { id: "salmao", label: "De salmão", match: /salmao/, kinds: ["douradinho"] },
  // Small or sweet snack cucumbers (7, 200-250 g) apart from ordinary ones.
  { id: "mini", label: "Mini ou doce", match: /\bmini\b|\bdoce\b/, kinds: ["pepino"] },
  // White pepper (14) apart from black, and natural yogurt with sugar added (25)
  // apart from plain: found reading the site, 25 December 2026. Pingo Doce sells
  // no ground black pepper, and its white one stood in for it.
  { id: "branca", label: "Branca", match: /\bbranca\b/, kinds: ["pimenta"] },
  { id: "acucarado", label: "Açucarado", match: /\bacucarad[oa]\b/, kinds: ["iogurte"] },
  // Cured shoulder (8) apart from ham, the leg: another cut. 25 December 2026.
  { id: "paleta", label: "Paleta", match: /\bpaletas?\b/, kinds: ["presunto"] },
  // Horned octopus (2), another and cheaper species, was Auchan's cheapest octopus. 25 December 2026.
  { id: "cabecudo", label: "Cabeçudo", match: /\bcabecudo\b/, kinds: ["polvo"] },
  // Sweet potato sticks for the oven or fryer (4) were compared with plain cubes to boil. 25 December 2026.
  { id: "palitos", label: "Em palitos", match: /\bpalitos\b/, kinds: ["batata-doce"] },
  // Kalamata olives (3) apart from ordinary green or black ones: Auchan's deli
  // Kalamata was 3.76 times Continente's green olives.
  { id: "kalamata", label: "Kalamata", match: /kalamata/, kinds: ["azeitona"] },
  // Sugar in single sachets or sticks (17 on sale at the three chains, 28
  // November 2026) apart from bags: with Auchan's brown-sugar bags out of stock,
  // its 50 sachets were its own-brand brown sugar, 5.34 times the bags (the
  // owner's yes, 29 November 2026).
  { id: "saquetas", label: "Saquetas e sticks", match: /saquetas?\b|\bsticks?\b/, kinds: ["acucar"] },
];
