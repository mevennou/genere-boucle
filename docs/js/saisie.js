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
