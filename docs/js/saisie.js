// Lecture des saisies et mise en forme des resultats.
//
// Tout ce qui transforme ce que tape le visiteur en nombres, et les nombres en
// phrases, vit ici et pas dans app.js : ce sont des fonctions pures, que les
// tests exercent sans navigateur. Une virgule decimale lue comme un
// separateur de milliers, c'est 4,5 km qui deviennent 45 ; ce genre d'erreur
// doit se voir dans un test, pas sur le terrain.

export const DISTANCE_MIN = 1;
export const DISTANCE_MAX = 100;
export const DENIVELE_MAX = 5000;

/** Nombre decimal ecrit a la francaise ou a l'anglaise, avec ou sans unite. */
function nombreSaisi(texte, unite) {
  let t = String(texte ?? "").trim().toLowerCase()
    .replace(/[\s\u00a0\u202f]+/g, "")
    .replace(",", ".");
  if (unite) t = t.replace(unite, "");
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(t)) return null;
  return parseFloat(t);
}

/**
 * Distance demandee, en kilometres. Renvoie { km } ou { erreur } : un message
 * qui dit quoi faire, pas seulement ce qui ne va pas.
 */
export function lisDistance(texte) {
  if (String(texte ?? "").trim() === "") {
    return { erreur: "Indique une distance en kilomètres, par exemple 5 ou 7,5." };
  }
  const km = nombreSaisi(texte, /km$/);
  if (km === null) {
    return { erreur: "La distance s'écrit en chiffres, par exemple 5 ou 7,5 (en kilomètres)." };
  }
  if (km < DISTANCE_MIN) {
    return { erreur: `Une boucle fait au moins ${DISTANCE_MIN} km.` };
  }
  if (km > DISTANCE_MAX) {
    return { erreur: `${DISTANCE_MAX} km au plus : au-delà, le calcul dans le `
                   + "navigateur prendrait trop de temps et de mémoire." };
  }
  return { km: Math.round(km * 10) / 10 };
}

/** Denivele positif vise, en metres. Renvoie { metres } ou { erreur }. */
export function lisDenivele(texte) {
  if (String(texte ?? "").trim() === "") {
    return { erreur: "Indique le dénivelé positif visé, en mètres, par exemple 150." };
  }
  const metres = nombreSaisi(texte, /(m|d\+|md\+|m\s*d\+)$/);
  if (metres === null) {
    return { erreur: "Le dénivelé s'écrit en chiffres, en mètres, par exemple 150." };
  }
  if (metres > DENIVELE_MAX) {
    return { erreur: `${DENIVELE_MAX} m au plus.` };
  }
  return { metres: Math.round(metres) };
}

/** 7.123 km -> « 7,12 km ». */
export function formatKm(metres, decimales = 2) {
  return `${(metres / 1000).toFixed(decimales).replace(".", ",")} km`;
}

// --- denivele demande -------------------------------------------------------

/**
 * Ce que le denivele obtenu dit de la demande, en une ou deux phrases.
 *
 * `demande` est le bilan du moteur : le mode, la cible, `obtenu`, `plage` (le
 * denivele des parcours acceptables, entre lesquels il a choisi, et leur
 * nombre dans `acceptables`) et `possible` (le meilleur parmi tous ceux de la
 * distance, meme mal dessines). `montee` est le denivele du profil affiche,
 * `distance` la longueur demandee en metres (celle dont parlent les phrases :
 * toutes les boucles comparees ne font pas exactement la meme), `boucle` faux
 * pour un parcours d'un point a un autre.
 *
 * Quand la plage est etroite, le reglage ne pouvait rien changer : on le dit.
 * Trois choix qui rendent la meme boucle sans un mot passent pour une panne.
 */
export function messageDenivele(demande, montee, distance, boucle = true) {
  if (!demande) return "";
  if (demande.ignore) {
    return '<p class="alerte">Le relief de la zone n\'a pas pu être lu pendant le '
         + "calcul : le dénivelé demandé n'a pas été pris en compte.</p>";
  }
  const entier = (v, defaut) => (Number.isFinite(v) ? Math.round(v) : defaut);
  const obtenu = entier(demande.obtenu, Math.round(montee));
  const possible = entier(demande.possible, obtenu);
  const plage = Array.isArray(demande.plage) && demande.plage.every(Number.isFinite)
    ? demande.plage.map(Math.round) : null;
  // « 10 km » plutot que « 10,0 km » : c'est la distance qu'on a tapee.
  const km = `${String(Math.round(distance / 100) / 10).replace(".", ",")} km`;
  // Une boucle, un parcours : le genre change tout le reste de la phrase.
  const v = boucle
    ? { ici: "Autour de ce départ", singulier: "boucle", pluriel: "boucles",
        un: "une seule boucle", tous: "toutes", ils: "elles", une: "Une boucle",
        il: "elle", le: "la", e: "e", celui: "celle-ci est la plus proche",
        aucun: "Aucune", plat: "La plus plate", vallonne: "La plus vallonnée",
        deplace: "déplace le départ" }
    : { ici: "Entre ces deux points", singulier: "parcours", pluriel: "parcours",
        un: "un seul parcours", tous: "tous", ils: "ils", une: "Un parcours",
        il: "il", le: "le", e: "", celui: "celui-ci est le plus proche",
        aucun: "Aucun", plat: "Le plus plat", vallonne: "Le plus vallonné",
        deplace: "déplace le départ ou l'arrivée" };
  const bloc = (classe, texte) => `<p class="${classe}">${texte}</p>`;
  const ecarte = (mot) => ` ${v.une} ${mot} existe (${possible} m), mais ${v.il} fait `
    + `des crochets ou repasse par ses propres rues : ${v.il} a été écarté${v.e}.`;
  // Le terrain ne laisse pas le choix : un seul parcours acceptable, ou des
  // parcours qui montent tous a peu pres autant.
  const pasLeChoix = plage && (demande.acceptables === 1
    || plage[1] - plage[0] <= Math.max(8, plage[1] * 0.15));
  const constat = !pasLeChoix ? ""
    : demande.acceptables === 1
      ? `${v.ici}, ${v.un} de ${km} évite les détours inutiles : le dénivelé ne peut `
        + "pas y être choisi."
      : `${v.ici}, les ${v.pluriel} de ${km} sans détour inutile montent ${v.tous} à peu près `
        + `autant (de ${plage[0]} à ${plage[1]} m) : ce réglage n'y change presque rien.`;

  if (demande.mode === "plat" || demande.mode === "max") {
    const plat = demande.mode === "plat";
    const mot = (plat ? "plus plat" : "plus vallonné") + v.e;
    const mieuxAilleurs = plat ? possible < obtenu - Math.max(15, obtenu * 0.2)
                               : possible > obtenu + Math.max(15, obtenu * 0.25);
    const suite = mieuxAilleurs ? ecarte(mot) : "";
    if (pasLeChoix) {
      return bloc("alerte", `${constat} Pour avoir le choix, change la distance ou `
                          + `${v.deplace}.${suite}`);
    }
    if (plage) {
      return bloc("info-bloc", `${plat ? v.plat : v.vallonne} des ${v.pluriel} de `
        + `${km} sans détour inutile ${v.ici.toLowerCase()} : selon le tracé, ${v.ils} `
        + `montent de ${plage[0]} à ${plage[1]} m.${suite}`);
    }
    return bloc("info-bloc", `Choisi${v.e} pour monter le `
      + `${plat ? "moins" : "plus"} possible, à distance égale.${suite}`);
  }

  const cible = entier(demande.cible, 0);
  const ecart = Math.round(montee) - cible;
  if (Math.abs(ecart) <= Math.max(15, cible * 0.2)) {
    return bloc("info-bloc", `Proche du dénivelé visé (${ecart >= 0 ? "+" : "−"}`
                           + `${Math.abs(ecart)} m).`);
  }
  const conseil = ecart < 0
    ? " Pour davantage, rapproche le départ des côtes ou allonge la distance."
    : " Pour moins, éloigne le départ des côtes ou choisis « Le plus plat possible ».";
  const mieuxAilleurs = Math.abs(possible - cible) + Math.max(10, cible * 0.1)
                        < Math.abs(obtenu - cible);
  const suite = mieuxAilleurs ? ecarte("plus proche de ta demande") : "";
  if (pasLeChoix) {
    return bloc("alerte", `${constat} ${v.aucun} n'approche les ${cible} m visés.`
                        + `${conseil}${suite}`);
  }
  if (plage) {
    const hors = cible < plage[0] || cible > plage[1];
    return bloc("alerte", `${v.ici}, les ${v.pluriel} de ${km} sans détour inutile montent de `
      + `${plage[0]} à ${plage[1]} m : ${v.celui} des ${cible} m visés.`
      + `${hors ? conseil : ""}${suite}`);
  }
  const parKm = Math.round(montee / (distance / 1000));
  return bloc("alerte", `${v.aucun} ${v.singulier} de cette distance n'approche `
    + `mieux les ${cible} m visés ${v.ici.toLowerCase()} : ${v.le} `
    + `plus proche en fait ${Math.round(montee)} (${parKm} m par km).${conseil}${suite}`);
}

// Types de voie OpenStreetMap, dits comme un coureur les reconnait sur place.
const TYPES = {
  footway: "chemin piéton ou trottoir",
  pedestrian: "rue piétonne",
  cycleway: "piste cyclable",
  path: "sentier",
  living_street: "zone de rencontre",
  residential: "rue de quartier",
  unclassified: "petite route",
  track: "chemin agricole ou forestier",
  service: "voie de desserte",
  road: "route",
  bridleway: "chemin équestre",
  tertiary: "route locale",
  tertiary_link: "bretelle",
  secondary: "route départementale",
  secondary_link: "bretelle",
  steps: "escalier",
};

/** Libelle francais d'un type de voie ; le code OSM reste lisible en repli. */
export function libelleType(type) {
  return TYPES[type] || type;
}

// --- lien de partage ------------------------------------------------------
// Les reglages voyagent dans le fragment (#...) : il ne quitte jamais le
// navigateur, ni vers GitHub ni vers personne. Le lien n'est fabrique que sur
// demande, puisqu'il contient le point de depart.

const NIVEAUX = ["strict", "normal", "tolerant"];
const MODES_RELIEF = ["libre", "plat", "cible", "max"];
const coord = (v) => Number(v).toFixed(5);

/** Fragment decrivant un parcours, a ajouter a l'adresse du site. */
export function fragmentLien({ depart, arrivee = null, km, niveau = "normal",
                               relief = null, variante = 0 }) {
  const champs = [`d=${coord(depart[0])},${coord(depart[1])}`];
  if (arrivee) champs.push(`a=${coord(arrivee[0])},${coord(arrivee[1])}`);
  champs.push(`km=${km}`);
  if (niveau !== "normal") champs.push(`n=${niveau}`);
  if (relief && relief.mode && relief.mode !== "libre") {
    champs.push(`r=${relief.mode}`);
    if (relief.mode === "cible") champs.push(`dp=${Math.round(relief.cible)}`);
  }
  if (variante > 0) champs.push(`v=${variante}`);
  return "#" + champs.join("&");
}

const pointDe = (texte) => {
  const morceaux = String(texte || "").split(",");
  if (morceaux.length !== 2) return null;
  const [lat, lon] = morceaux.map(Number);
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
  return [lat, lon];
};

/**
 * Relit un fragment. Renvoie null s'il ne decrit pas un parcours complet : un
 * lien abime ne doit pas lancer de calcul sur des valeurs inventees.
 */
export function litFragment(fragment) {
  const brut = String(fragment || "").replace(/^#/, "");
  if (!brut) return null;
  const champs = new Map(brut.split("&").map((c) => {
    const i = c.indexOf("=");
    return i < 0 ? [c, ""] : [c.slice(0, i), decodeURIComponent(c.slice(i + 1))];
  }));
  const depart = pointDe(champs.get("d"));
  const { km } = lisDistance(champs.get("km"));
  if (!depart || !km) return null;
  const arrivee = champs.has("a") ? pointDe(champs.get("a")) : null;
  if (champs.has("a") && !arrivee) return null;
  const niveau = NIVEAUX.includes(champs.get("n")) ? champs.get("n") : "normal";
  let relief = { mode: "libre" };
  const mode = champs.get("r");
  if (MODES_RELIEF.includes(mode)) {
    relief = { mode };
    if (mode === "cible") {
      const { metres } = lisDenivele(champs.get("dp"));
      relief = metres === undefined ? { mode: "libre" } : { mode, cible: metres };
    }
  }
  const variante = Math.max(0, Math.min(50, parseInt(champs.get("v"), 10) || 0));
  return { depart, arrivee, km, niveau, relief, variante };
}
