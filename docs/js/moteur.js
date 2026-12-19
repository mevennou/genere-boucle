// Orchestration : portage de genere(). La source de donnees est injectee, ce
// qui permet aux tests de faire tourner l'algorithme complet sur un reseau
// fabrique, sans reseau ni Overpass.

import { distanceHaversine } from "./geo.js";
import { noeudsInfranchissables, expositionRoute, LIBELLES_QUALITE } from "./regles.js";
import {
  construitGrapheBrut, contracte, supprimeImpasses, composante, restreint,
  construitCSR, IndexSpatial, composantesUtiles,
} from "./graphe.js";
import { Routeur } from "./routage.js";
import {
  chercheBoucle, affineBoucle, chercheTrajet, affineTrajet,
  polyligneDuTrajet, viragesSerres, compareNote, ecartDistance,
  termeRelief, noteAvecRelief, viragesDe,
} from "./boucle.js";
import { repartition, allege } from "./sortie.js";
import { echantillonne, denivele } from "./altitude.js";
import { detecteCorridors } from "./corridors.js";
import { mesureDoublement, mesureBouclettes } from "./controle.js";

export class DonneesIndisponibles extends Error {}
export class BoucleIntrouvable extends Error {}

const km = (m) => (m / 1000).toFixed(2);

// Jusqu'ou un repli anti-doublement peut s'ecarter de la distance demandee,
// en ecart pondere : la tolerance elle-meme, soit 5 % de plus ou 0,5 % de
// moins. La distance est la seule chose que le coureur ait demandee ; une
// petite boucle se voit sur la carte et s'annonce, dix pour cent de moins ne
// se rattrapent qu'en tournant autour du pate de maisons a l'arrivee. Une
// marge d'un cinquieme rendait neuf kilometres pour dix des que le meilleur
// trace avait un defaut.
export const MARGE_REPLI = 0.05;

// En deca, une composante du reseau ne peut pas porter un parcours : ce n'est
// pas un quartier, c'est un ilot.
const MIN_NOEUDS_COEUR = 20;

// Jusqu'ou chercher une voie reliee au reste, quand le point pose n'en touche
// aucune. La meme portee que la recherche initiale : au-dela, il n'y a plus
// rien a proposer.
const PORTEE_SECOURS = 1500;

// Ce qu'une amorce en impasse peut representer de la distance demandee. Une
// boucle la court deux fois : au-dela, ce n'est plus l'acces au parcours,
// c'en est la moitie en aller-retour. Une campagne dont on a retire les
// routes rapides n'est plus qu'un arbre de chemins, et le premier noeud du
// reseau maille pouvait s'y trouver a trois kilometres et demi : huit
// kilometres demandes, trente-six rendus.
const PART_AMORCE = 0.15;

// Repetition admise en dernier recours, quand aucun candidat ne tient la
// distance sous le plafond ordinaire. Un depart pose sur une petite boucle
// que le reste du reseau ne rejoint que par un seul passage ne peut pas
// s'en eloigner sans repasser par la : refuser toute repetition le
// condamnait au tour de son pate de maisons, 1,6 km pour 8 demandes.
const REPETITION_RECOURS = 0.25;

// Quand une seule boucle ne peut vraiment pas tenir la distance — elle en
// manque plus d'un vingtieme ou la depasse d'un cinquieme —, une boucle plus
// courte a faire plusieurs fois vaut mieux qu'un parcours faux : quatorze
// kilometres, c'est deux fois une boucle de sept. Pas avant : refaire la
// meme boucle est un pis-aller, pas une facon de gagner en precision.
const MANQUE_TOURS = 0.05;
const SURPLUS_TOURS = 0.20;
// Au-dela de quatre tours, ou sous deux kilometres, ce n'est plus une boucle
// a refaire, c'est un tour de pate de maisons : mieux vaut alors le meilleur
// parcours unique, et l'annoncer tel qu'il est.
const TOURS_MAX = 4;
const BOUCLE_MIN = 2000;

// Combien de candidats le controle geometrique examine, du meilleur au moins
// bon. Les traces sans defaut ne sont pas forcement les mieux classes sur la
// distance : en regarder une poignee ne suffisait pas a en trouver un.
const CANDIDATS_EXAMINES = 120;

// Nombre de points de passage essayes pour un parcours d'un point a un autre.
// Au-dela de quatre, l'arc se plie assez pour tenir une longue distance entre
// deux points proches sans se refermer en lacets.
const POINTS_DE_PASSAGE = [1, 2, 3, 4, 5, 6];

// Deux traces qui partagent plus de la moitie de leur dessin ne sont pas deux
// boucles differentes : « autre boucle » doit montrer autre chose que la meme
// avec deux rues de decalage. Le dessin se compare par cases de 50 m.
const RESSEMBLANCE_MAX = 0.5;
const CASE_SIGNATURE = 50;

// Surcout de pente quand on cherche le plat, rabais quand on cherche le
// relief : un troncon a 5 % de pente moyenne coute 40 % de plus, ou 30 % de
// moins. Une preference de trajet, pas un interdit : la distance et l'absence
// d'aller-retour passent toujours avant.
const POIDS_PENTE = 8;

// Portion longee de plus que le trace le moins defectueux qu'on accepte pour
// mieux tenir le denivele demande : une centaine de metres le long d'une rue
// deja courue, contre une boucle qui monte vraiment, ou qui reste a plat.
const margeRelief = (cibleM) => Math.max(100, cibleM * 0.02);

// Repetition admise en plus de la boucle la plus econe quand le denivele
// departage les boucles : cinquante metres repasses, ou un pour cent de la
// distance au-dela de cinq kilometres, ne se remarquent pas a pied. Sans
// cette latitude, deux metres de repetition en plus suffisaient a ecarter une
// boucle bien plus vallonnee, et le relief ne choisissait plus rien.
const REPETITION_TOLEREE_RELIEF = 50;

/** Objectif de denivele normalise, ou null s'il n'y en a pas. */
export function objectifRelief(relief) {
  if (!relief) return null;
  if (relief.mode === "plat" || relief.mode === "max") return { mode: relief.mode };
  if (relief.mode === "cible") {
    const cible = Number(relief.cible);
    return cible >= 0 && Number.isFinite(cible) ? { mode: "cible", cible } : null;
  }
  return null;
}

/**
 * Denivele positif d'une suite de points, mesure exactement comme le profil
 * affiche : reechantillonnage tous les 25 m, seuil d'accumulation de 3 m.
 * Sans cela, la boucle choisie pour ses 150 m de denivele en afficherait 190.
 */
export function monteePoints(terrain, points) {
  const { points: echantillons } = echantillonne(points, 25);
  const altitudes = [];
  for (const [lat, lon] of echantillons) {
    const a = terrain.altitude(lat, lon);
    if (a !== null) altitudes.push(a);
  }
  return denivele(altitudes, 3).montee;
}

/**
 * Raideur de chaque arete : montees et descentes cumulees, rapportees a sa
 * longueur. Elle sert a orienter le routage vers le plat ou vers les pentes.
 */
function raideurs(terrain, aretes, latN, lonN) {
  const altitude = new Float32Array(latN.length);
  const lue = new Uint8Array(latN.length);
  const altitudeDe = (n) => {
    if (!lue[n]) {
      const a = terrain.altitude(latN[n], lonN[n]);
      altitude[n] = a === null ? NaN : a;
      lue[n] = 1;
    }
    return altitude[n];
  };
  return Float64Array.from(aretes, (arete) => {
    const valeurs = [];
    for (const n of arete.polyligne) {
      const a = altitudeDe(n);
      if (!Number.isNaN(a)) valeurs.push(a);
    }
    if (valeurs.length < 2 || arete.longueur <= 0) return 0;
    const { montee, descente } = denivele(valeurs, 2);
    return (montee + descente) / arete.longueur;
  });
}

/** Cases de 50 m traversees par un trace : de quoi comparer deux dessins. */
function signature(points) {
  const cases = new Set();
  for (const [lat, lon] of echantillonne(points, 25).points) {
    cases.add(`${Math.floor(lat * 111320 / CASE_SIGNATURE)}:`
            + `${Math.floor(lon * 111320 * Math.cos(lat * Math.PI / 180) / CASE_SIGNATURE)}`);
  }
  return cases;
}

/** Vrai si deux dessins partagent plus de la moitie du plus court. */
export function ressemble(a, b) {
  const [petit, grand] = a.size <= b.size ? [a, b] : [b, a];
  let communes = 0;
  for (const c of petit) if (grand.has(c)) communes++;
  return communes / Math.max(1, petit.size) > RESSEMBLANCE_MAX;
}

/**
 * Sert la `variante`-ieme boucle. La premiere est la meilleure ; chacune des
 * suivantes est la meilleure de celles qui ne ressemblent a aucune des
 * precedentes. Memes donnees, memes reglages : toujours la meme suite, si
 * bien qu'un lien partage sur « la troisieme » montre bien la troisieme.
 *
 * La variante zero est exactement le choix d'avant : rien ne change pour qui
 * ne demande pas d'autre boucle.
 */
function serVariante(variante, meilleur, reserve, cible, seuils, pointsDe,
                     affine, signatureDe, margeDefaut = 0, relief = null) {
  const servis = [];
  let rendu = null;
  // Une autre boucle doit tenir la distance aussi bien que la premiere, et
  // ne pas repasser bien davantage par les memes voies : en proposer une de
  // huit kilometres pour cinq demandes, ou avec trois cents metres
  // d'aller-retour, ce n'est pas une variante, c'est une regression.
  let erreurMax = Infinity, partMax = Infinity;
  const part = (c) => (c[1] ? c[2] / c[1] : 1);
  for (let i = 0; i <= variante; i++) {
    const inedit = (c) => !servis.some((s) => ressemble(signatureDe(c), signatureDe(s)));
    const libres = i === 0 ? reserve
      : reserve.filter((c) => ecartDistance(c[1], cible) <= erreurMax
                              && part(c) <= partMax && inedit(c));
    let tete = i === 0 ? meilleur : libres[0];
    if (!tete) return { rendu, servie: i - 1, epuisee: true };
    if (i > 0) {
      const affinee = affine(tete);
      if (inedit(affinee)) tete = affinee;
    }
    rendu = choisitTracePropre(tete, libres, cible, seuils, pointsDe, CANDIDATS_EXAMINES,
                               margeDefaut, relief);
    servis.push(rendu[0]);
    if (i === 0) {
      erreurMax = Math.max(ecartDistance(rendu[0][1], cible), MARGE_REPLI);
      partMax = Math.max(part(rendu[0]) + 0.01, 0.02);
    }
  }
  return { rendu, servie: variante, epuisee: false };
}

/**
 * Choisit, parmi les candidats classes du meilleur au moins bon, celui dont
 * le dessin tient la route : ni portion longee, ni petite boucle ajoutee.
 *
 * Le repli ne porte que sur des candidats qui tiennent encore la distance.
 * Sans ce garde-fou, le plus court chemin direct — qui ne double evidemment
 * rien, puisqu'il ne fait aucun detour — finissait par etre retenu : 15 km
 * demandes, 1 km rendu. Mieux vaut un parcours qui longe cent metres de
 * lui-meme, et le dire, qu'un parcours a la bonne allure mais dix fois trop
 * court.
 *
 * L'ordre de preference est explicite : d'abord un trace sans rien a redire,
 * sinon celui dont les defauts sont les plus courts — portions longees et
 * petites boucles comptees ensemble — et le defaut restant est alors annonce.
 * Preferer d'office un trace sans portion longee retenait un parcours qui
 * gardait 1,8 km de crochets plutot qu'un voisin qui longeait 400 m.
 *
 * `margeDefaut` sert quand une autre preference est en jeu, le denivele : la
 * ou toutes les boucles longent un peu d'elles-memes, retenir d'office la
 * moins defectueuse revenait a ignorer le relief, et « le plus de denivele »
 * rendait moins que « le plus plat ». Parmi les traces qui ne longent guere
 * plus que le moins pire, on prend alors le mieux note. A zero, rien ne
 * change.
 *
 * `relief`, quand un denivele est demande, confie le choix final a
 * choixSelonRelief. Sans lui, rien ne change.
 */
export function choisitTracePropre(meilleur, reserve, cible, seuils,
                                   pointsDe, maximum, margeDefaut = 0, relief = null) {
  const erreurDe = (candidat) => ecartDistance(candidat[1], cible);
  // Le repli reste dans la marge, ou a l'ecart qu'avait deja le meilleur : sur
  // un reseau qui sature, manquer la distance est acceptable, s'en eloigner
  // davantage pour un dessin plus net ne l'est pas. L'ecart ne s'additionne
  // pas : un meilleur deja a vingt pour cent ne donne pas droit a quarante.
  const erreurMax = Math.max(erreurDe(meilleur), MARGE_REPLI);
  const tous = [
    meilleur,
    ...reserve.filter((c) => c !== meilleur && erreurDe(c) <= erreurMax),
  ];
  if (relief) {
    return choixSelonRelief(sansDoublons(tous).slice(0, maximum), seuils, pointsDe,
                            margeDefaut, cible, relief);
  }
  const candidats = tous.slice(0, maximum);

  const mesures = [];
  let defautMin = Infinity;
  for (const candidat of candidats) {
    const points = pointsDe(candidat);
    const mesure = { candidat, doublement: mesureDoublement(points),
                     bouclettes: mesureBouclettes(points) };
    if (mesure.doublement.longueur <= seuils.doublement
        && mesure.bouclettes.longueur <= seuils.bouclettes) return rendu(mesure);
    mesure.defaut = mesure.doublement.longueur + mesure.bouclettes.longueur;
    defautMin = Math.min(defautMin, mesure.defaut);
    mesures.push(mesure);
  }
  // Les candidats sont dans l'ordre des notes : le premier qui tient la
  // marge est le mieux note d'entre eux. Sans marge, c'est le premier des
  // moins defectueux, comme avant.
  return rendu(mesures.find((m) => m.defaut <= defautMin + margeDefaut));
}

const rendu = (m) => [m.candidat, m.doublement, m.bouclettes];

/**
 * Un seul exemplaire de chaque trace, dans l'ordre recu. Seize orientations
 * et huit formes retombent souvent sur la meme boucle : a 4,5 km du
 * Technopole de Brest, les cent vingt premiers candidats n'en comptaient que
 * huit differentes.
 */
export function sansDoublons(candidats) {
  const vus = new Set();
  return candidats.filter((c) => {
    const cle = c[3].join(",");
    if (vus.has(cle)) return false;
    vus.add(cle);
    return true;
  });
}

/**
 * Choix final quand un denivele est demande.
 *
 * Prendre le premier trace net dans l'ordre des notes laissait le relief au
 * dernier rang : la note compte la repetition d'abord, si bien que deux
 * metres repasses en plus ecartaient une boucle bien plus vallonnee, et les
 * copies d'une meme boucle remplissaient la fenetre examinee. « Le plus
 * plat » et « le plus de denivele » rendaient alors le meme parcours.
 *
 * Ici, chaque trace ne compte qu'une fois. Les boucles acceptables sont les
 * nettes, ou a defaut celles qui ne longent guere plus d'elles-memes que la
 * moins defectueuse (`margeDefaut`), et qui ne repassent pas sensiblement
 * plus par les memes voies que la plus econe d'entre elles. Parmi elles, le
 * relief decide ; a terme egal, l'ordre des notes.
 *
 * Renvoie, en plus du choix, la plage de denivele de ces boucles et leur
 * nombre : quand la plage est etroite, l'interface dit que le terrain ne
 * laisse pas le choix, plutot que de servir trois fois la meme boucle sans un
 * mot.
 */
function choixSelonRelief(candidats, seuils, pointsDe, margeDefaut, cible, relief) {
  // Le relief ne rachete pas la distance : si le meilleur tient la
  // tolerance, le choix se fait entre boucles qui la tiennent aussi.
  const dansTolerance = candidats[0][0][0] === 0;
  const mesures = [];
  for (const candidat of candidats) {
    if (dansTolerance && candidat[0][0] !== 0) continue;
    const points = pointsDe(candidat);
    const doublement = mesureDoublement(points);
    const bouclettes = mesureBouclettes(points);
    mesures.push({
      candidat, doublement, bouclettes,
      net: doublement.longueur <= seuils.doublement
           && bouclettes.longueur <= seuils.bouclettes,
      defaut: doublement.longueur + bouclettes.longueur,
    });
  }
  let acceptables = mesures.filter((m) => m.net);
  if (!acceptables.length) {
    const defautMin = Math.min(...mesures.map((m) => m.defaut));
    acceptables = mesures.filter((m) => m.defaut <= defautMin + margeDefaut);
  }
  const repetitionMin = Math.min(...acceptables.map((m) => m.candidat[2]));
  const ecart = Math.max(REPETITION_TOLEREE_RELIEF, cible * 0.01);
  acceptables = acceptables.filter((m) => m.candidat[2] <= repetitionMin + ecart);

  let choix = acceptables[0];
  for (const m of acceptables) {
    if (relief.terme(m.candidat) < relief.terme(choix.candidat)) choix = m;
  }
  const montees = acceptables.map((m) => relief.montee(m.candidat));
  return [...rendu(choix), {
    plage: [Math.round(Math.min(...montees)), Math.round(Math.max(...montees))],
    acceptables: acceptables.length,
    montee: Math.round(relief.montee(choix.candidat)),
  }];
}

/**
 * Releve le plafond de repetition quand, dessous, rien ne tient la distance.
 *
 * Le candidat de recours doit alors meriter sa place : un metre couru deux
 * fois compte comme un metre manquant, et il ne l'emporte que si la somme
 * des deux est plus faible. Huit kilometres dont un cinquieme repete valent
 * mieux qu'un tour de pate de maisons ; sept kilometres et demi sans rien
 * repeter valent mieux que huit dont un quart en aller-retour.
 *
 * Renvoie [meilleur, plafond] : le plafond retenu vaut ensuite pour
 * l'affinage et pour la reserve du controle geometrique.
 */
function recoursRepetition(meilleur, variantes, cible, repetitionMax, journal, quoi) {
  if (meilleur !== null && meilleur[0][0] === 0) return [meilleur, repetitionMax];
  const part = (c) => (c[1] ? c[2] / c[1] : 1.0);
  const cout = (c) => ecartDistance(c[1], cible) + part(c);
  let recours = null;
  for (const c of variantes) {
    if (part(c) <= repetitionMax || part(c) > REPETITION_RECOURS) continue;
    if (recours === null || cout(c) < cout(recours)) recours = c;
  }
  if (recours === null || (meilleur !== null && cout(recours) >= cout(meilleur))) {
    return [meilleur, repetitionMax];
  }
  journal(`  aucun ${quoi} a cette distance sans repasser par les memes voies : `
        + `jusqu'a ${(REPETITION_RECOURS * 100).toFixed(0)} % de repetition admis`);
  return [recours, REPETITION_RECOURS];
}

/**
 * Ce qu'on accepte de laisser passer sur le dessin final. Une portion longee
 * se compte en part de la distance ; une bouclette, elle, n'a pas de taille
 * acceptable : le seuil vaut le plancher de detection, donc toute bouclette
 * reperee compte.
 */
function seuilsGeometriques(cibleM) {
  return { doublement: Math.max(30, cibleM * 0.005), bouclettes: 60 };
}

/** Dit ce qui reste a redire sur le trace retenu, plutot que de le taire. */
function annonceDefauts(journal, quoi, remplace, doublement, bouclettes, seuils) {
  if (remplace) {
    journal(`  ${quoi === "boucle" ? "la meilleure boucle" : "le meilleur parcours"} `
          + "avait un defaut de trace : candidat suivant retenu");
  }
  if (doublement.longueur > seuils.doublement) {
    journal(`  aucun ${quoi} sans portion doublee a cette distance : le meilleur `
          + `longe ${doublement.longueur.toFixed(0)} m de lui-meme`);
  }
  if (bouclettes.longueur > seuils.bouclettes) {
    journal(`  aucun ${quoi} sans petite boucle a cette distance : il en reste `
          + `${bouclettes.nombre} (${bouclettes.longueur.toFixed(0)} m au total)`);
  }
}

export async function genere({
  lat, lon, cibleM, niveau = "normal", caps = 16, sommets = [3, 4, 5, 6],
  excentres = [false, true],
  iterations = 10, tolerance = 0.05, repetitionMax = 0.12, maxPoints = 3000,
  arrivee = null, rafraichir = false, journal = () => {}, source,
  relief = null, variante = 0,
}) {
  const objectif = objectifRelief(relief);
  // 1. reseau OSM ---------------------------------------------------------
  let rayon = cibleM * 0.40 + 800;
  let centreLat = lat, centreLon = lon;
  if (arrivee) {
    centreLat = (lat + arrivee[0]) / 2.0;
    centreLon = (lon + arrivee[1]) / 2.0;
    rayon += distanceHaversine(lat, lon, arrivee[0], arrivee[1]) / 2.0;
  }
  rayon = Math.min(rayon, 25000);
  journal(`1/5 Reseau OpenStreetMap dans un rayon de ${rayon.toFixed(0)} m`);
  if (rayon > 8000) {
    journal("  zone etendue : compter un peu de patience la premiere fois, "
          + "puis c'est en cache");
  }

  // Le relief n'est lu que si un denivele est demande : ce sont plusieurs
  // centaines de kilo-octets, inutiles sinon. Il se telecharge en meme temps
  // que le reseau.
  const [voies, balisesRes, barrieresRes, terrainRes] = await Promise.all([
    source.reseau(centreLat, centreLon, rayon, rafraichir, journal),
    source.itineraires(centreLat, centreLon, rayon, rafraichir, journal)
      .catch((e) => e),
    source.barrieres(centreLat, centreLon, rayon, rafraichir, journal)
      .catch((e) => e),
    objectif && source.relief
      ? Promise.resolve().then(() => source.relief(centreLat, centreLon, rayon, journal))
        .catch((e) => e)
      : null,
  ]);

  let terrain = null;
  if (objectif) {
    if (terrainRes && !(terrainRes instanceof Error)) {
      terrain = terrainRes;
      journal(`  relief de la zone lu (tuiles de terrain au zoom ${terrain.zoom})`);
    } else {
      journal("  relief indisponible : le denivele demande sera ignore");
    }
  }
  const actif = terrain ? objectif : null;

  const bloques = barrieresRes instanceof Error
    ? new Set() : noeudsInfranchissables(barrieresRes);
  if (bloques.size) {
    journal(`  ${bloques.size} obstacles infranchissables releves (portails, clotures)`);
  }
  let balises;
  if (balisesRes instanceof Error) {
    journal("  itineraires balises indisponibles : les chemins non documentes "
          + "seront ecartes");
    balises = new Set();
  } else {
    balises = balisesRes;
    journal(`  ${balises.size} voies appartiennent a un itineraire pedestre balise`);
  }

  // 2. filtrage de praticabilite ------------------------------------------
  journal("2/5 Filtrage de praticabilite");
  const G = construitGrapheBrut(voies, niveau, balises, bloques);
  const { brut, nbNoeuds, lat: latN, lon: lonN } = G;
  journal(`  ${G.retenues} voies sur ${voies.length} retenues comme praticables `
        + `(${voies.length - G.retenues} ecartees comme impraticables ou interdites)`);
  // Les routes ecartees pour le danger sont dites a part : quand elles seules
  // reliaient le depart au reste, le refus doit dire pourquoi, et comment le
  // lever en connaissance de cause.
  let indiceDanger = "";
  if (niveau !== "tolerant") {
    const dangereuses = voies.filter((v) => expositionRoute(v.tags || {}) === "danger").length;
    if (dangereuses) {
      journal(`  dont ${dangereuses} routes sans trottoir a 70 km/h ou plus, `
            + "trop dangereuses a pied");
      indiceDanger = " Les routes sans trottoir à 70 km/h ou plus sont écartées "
                   + "par sécurité ; le réglage « Tous les sentiers » les "
                   + "accepte, à ne choisir qu'en les connaissant.";
    }
  }
  if (G.nbAvecAretes < 50) {
    throw new BoucleIntrouvable(
      "Trop peu de voies praticables autour de ce point. Essaie le réglage "
      + "« Tous les sentiers », ou un départ plus proche d'une zone habitée."
      + indiceDanger);
  }

  const avecAretes = [];
  for (let n = 0; n < nbNoeuds; n++) if (brut[n]) avecAretes.push(n);
  const indexComplet = new IndexSpatial(latN, lonN, avecAretes);
  let [departBrut, ecartDepart] = indexComplet.plusProche(lat, lon);
  if (departBrut === null) {
    throw new BoucleIntrouvable(
      "Aucun chemin praticable à proximité du départ. Pose-le sur une rue ou "
      + "un chemin : zoome pour vérifier qu'il n'est pas en mer ou au milieu "
      + "d'un champ.");
  }
  journal(`  depart accroche a ${ecartDepart.toFixed(0)} m du point demande`);

  let arriveeBrut = null, ecartArrivee = 0.0;
  if (arrivee) {
    [arriveeBrut, ecartArrivee] = indexComplet.plusProche(arrivee[0], arrivee[1]);
    if (arriveeBrut === null) {
      throw new BoucleIntrouvable(
        "Aucun chemin praticable à proximité de l'arrivée. Pose-la sur une rue "
        + "ou un chemin.");
    }
  }

  // 3. suppression des impasses -------------------------------------------
  journal("3/5 Suppression des impasses (aucun demi-tour possible ensuite)");
  const proteges = new Set([departBrut]);
  if (arriveeBrut !== null) proteges.add(arriveeBrut);
  const { aretes, adjacence } = contracte(brut, nbNoeuds, proteges);
  let coeur = supprimeImpasses(aretes, adjacence, nbNoeuds);
  let nbCoeur = 0;
  for (let n = 0; n < nbNoeuds; n++) if (coeur[n]) nbCoeur += coeur[n].length;
  journal(`  ${aretes.length} aretes, ${Math.floor(nbCoeur / 2)} apres elagage `
        + "des culs-de-sac");

  const { couloir, nbJumelages, decalage, alignement } =
    detecteCorridors(aretes, latN, lonN);
  if (nbJumelages) {
    journal(`  ${nbJumelages} voies doublees d'un trottoir cartographie a part : `
          + "regroupees, pour qu'aller par l'une et revenir par l'autre compte "
          + "comme un aller-retour");
  }

  const routeur = new Routeur(construitCSR(adjacence, nbNoeuds), aretes,
                              latN, lonN, nbNoeuds, couloir, decalage, alignement);

  // Le reseau n'est pas d'un seul tenant. On retient les composantes capables
  // de porter le parcours demande, et c'est a l'une d'elles que les points
  // s'accrochent : le noeud le plus proche a vol d'oiseau appartient souvent a
  // un ilot — les allees d'un campus, un lotissement ferme — qui ne mene nulle
  // part. C'est ce qui se produisait des qu'une adresse ou une geolocalisation
  // posait le depart au milieu d'un site plutot que sur une rue.
  let utiles = composantesUtiles(coeur, aretes, nbNoeuds,
    { minNoeuds: MIN_NOEUDS_COEUR, minLongueur: cibleM * 0.5 });
  if (!utiles.size) {
    utiles = composantesUtiles(coeur, aretes, nbNoeuds, { minNoeuds: MIN_NOEUDS_COEUR });
  }
  if (!utiles.size) {
    throw new BoucleIntrouvable(
      "Les rues et chemins praticables autour du départ sont trop peu reliés "
      + "entre eux pour y tracer une boucle. Essaie un autre départ, ou le "
      + "réglage « Tous les sentiers »." + indiceDanger);
  }
  const indexUtile = new IndexSpatial(latN, lonN, utiles);

  const accroche = (brut, ecart, point, quoi) => {
    // 1. Deja sur le reseau utile : rien a faire.
    if (utiles.has(brut)) return { noeud: brut, amorce: [], longueur: 0, ecart };

    // 2. Sur une voie sans issue qui y mene : on la remonte, et cette amorce
    //    est le seul aller-retour inevitable — tant qu'elle reste courte.
    const [noeud, trajet] = routeur.rejointCoeur(adjacence, brut, (n) => utiles.has(n));
    let raison = "n'est relié à aucune rue praticable";
    if (noeud !== null) {
      const longueur = routeur.longueurTrajet(trajet);
      if (longueur <= cibleM * PART_AMORCE) {
        journal(`  amorce depuis l'impasse ${quoi} : ${longueur.toFixed(0)} m `
              + "(seul aller-retour inevitable)");
        return { noeud, amorce: trajet, longueur, ecart };
      }
      raison = `ne rejoint le réseau qu'au bout de ${longueur.toFixed(0)} m d'impasse`;
    }

    // 3. Sur un ilot sans issue, ou au bout d'une impasse trop longue : on
    //    prend la voie reliee au reste la plus proche, et le resultat dit ou le
    //    parcours commence vraiment — c'est a l'interface de replacer le
    //    marqueur, pour que la carte montre le depart reel plutot que de
    //    laisser croire qu'il est reste ou on l'avait pose.
    const [secours, distance] = indexUtile.plusProche(point[0], point[1],
                                                      PORTEE_SECOURS);
    if (secours === null) {
      throw new BoucleIntrouvable(
        `Le point ${quoi} ${raison}, et aucune voie reliée au reste ne se `
        + "trouve à moins d'un kilomètre et demi. Pose le point plus près "
        + "d'une rue ou d'un chemin." + indiceDanger);
    }
    journal(`  point ${quoi} deplace de ${distance.toFixed(0)} m : l'endroit `
          + `pose ${raison}`);
    return { noeud: secours, amorce: [], longueur: 0, ecart: distance,
             deplace: distance };
  };

  const pose = accroche(departBrut, ecartDepart, [lat, lon], "de départ");
  const deplaceDepart = pose.deplace || 0;
  const depart = pose.noeud;
  const amorce = pose.amorce;
  const longueurAmorce = pose.longueur;
  ecartDepart = pose.ecart;

  let noeudArrivee = depart, amorceArrivee = [], longueurAmorceArrivee = 0.0;
  let deplaceArrivee = 0;
  if (arrivee) {
    const fin = accroche(arriveeBrut, ecartArrivee, arrivee, "d'arrivée");
    noeudArrivee = fin.noeud;
    amorceArrivee = fin.amorce;
    longueurAmorceArrivee = fin.longueur;
    ecartArrivee = fin.ecart;
    deplaceArrivee = fin.deplace || 0;
    journal(`  arrivee accrochee a ${ecartArrivee.toFixed(0)} m du point demande`);
  }

  const atteignables = composante(coeur, depart);
  coeur = restreint(coeur, atteignables, nbNoeuds);
  if (atteignables.size < 20) {
    throw new BoucleIntrouvable(
      "Les rues et chemins praticables autour du départ sont trop peu reliés "
      + "entre eux pour y tracer une boucle. Essaie un autre départ, ou le "
      + "réglage « Tous les sentiers »." + indiceDanger);
  }
  if (arrivee && !coeur[noeudArrivee]) {
    throw new BoucleIntrouvable(
      "Aucun itinéraire praticable ne relie le départ à l'arrivée. Vérifie les "
      + "deux points, ou choisis des chemins moins exigeants." + indiceDanger);
  }
  const indexCoeur = new IndexSpatial(latN, lonN, atteignables);
  const routeurCoeur = new Routeur(construitCSR(coeur, nbNoeuds), aretes,
                                   latN, lonN, nbNoeuds, couloir, decalage,
                                   alignement);

  // Denivele demande : de quoi noter les candidats, et orienter le routage.
  // Sans objectif, ces outils n'existent pas et rien ne change dans la
  // recherche, au metre pres.
  const pointsDe = (essai) =>
    allege(polyligneDuTrajet(essai[3], aretes).map((n) => [latN[n], lonN[n]]), maxPoints);
  const outils = actif ? outilsRelief({
    objectif: actif, terrain, routeur: routeurCoeur, aretes, latN, lonN, amorce,
    amorceArrivee, journal,
  }) : null;

  // Signatures des dessins, pour « autre boucle » : calculees a la demande,
  // une fois par candidat.
  const signatures = new WeakMap();
  const signatureDe = (candidat) => {
    let s = signatures.get(candidat);
    if (!s) { s = signature(pointsDe(candidat)); signatures.set(candidat, s); }
    return s;
  };

  // 4. recherche -----------------------------------------------------------
  if (arrivee) {
    return traceVersArrivee({
      routeur: routeurCoeur, aretes, latN, lonN, indexCoeur, depart, noeudArrivee,
      departLL: [lat, lon], arriveeLL: arrivee, cibleM, amorce, amorceArrivee,
      longueurAmorce, longueurAmorceArrivee, iterations, tolerance,
      repetitionMax, maxPoints, ecartDepart, journal,
      deplaceDepart, deplaceArrivee, indiceDanger, outils, objectif, variante,
      pointsDe, signatureDe,
    });
  }

  const budget = Math.max(cibleM - 2 * longueurAmorce, cibleM * 0.3);
  // Le polygone se pose sur le depart reel, pas sur le point clique : quand
  // celui-ci a du etre deplace, ou rejoint le reseau par une impasse, une
  // forme dont le depart est un sommet partirait sinon d'un endroit ou le
  // parcours ne passe pas.
  const latDepart = latN[depart], lonDepart = lonN[depart];
  const formes = sommets.length * excentres.length;

  // Une recherche complete : toutes les orientations, toutes les formes.
  // Renvoie le meilleur candidat sous le plafond de repetition, et toutes les
  // tentatives en reserve. `biais` oriente le routage vers le plat (+1) ou
  // vers les pentes (-1) ; chaque candidat garde la trace du sien, pour etre
  // affine avec les memes poids que ceux qui l'ont produit.
  const recherche = async (cible, enTete, nTours = 1,
                           biais = outils ? outils.biaisInitial : 0) => {
    journal(enTete);
    if (outils) outils.oriente(biais);
    const noter = outils ? outils.noter(nTours) : null;
    let meilleur = null;
    // Toutes les tentatives valides sont gardees en reserve : si le meilleur
    // candidat se revele avoir un defaut de trace, on prend le suivant plutot
    // que de le servir tel quel.
    const variantes = [];
    for (let indexCap = 0; indexCap < caps; indexCap++) {
      const cap = indexCap * 360.0 / caps;
      let ligne = `  cap ${String(Math.round(cap)).padStart(3)} deg :`;
      for (const excentre of excentres) {
        for (const nbSommets of sommets) {
          // « 4s » : carre centre sur le depart ; « 4e » : carre dont le
          // depart est un sommet.
          const forme = `${nbSommets}${excentre ? "e" : "s"}`;
          const essai = chercheBoucle(routeurCoeur, aretes, latN, lonN, indexCoeur,
                                      depart, latDepart, lonDepart, cible, cap,
                                      nbSommets, iterations, tolerance, variantes,
                                      excentre, noter);
          if (essai === null) { ligne += `  ${forme}: -`; continue; }
          const [note, longueur, repetee] = essai;
          const part = longueur ? repetee / longueur : 1.0;
          ligne += `  ${forme}: ${km(longueur + 2 * longueurAmorce)}km/`
                 + `${(part * 100).toFixed(0)}%`;
          if (part > repetitionMax) continue;
          if (meilleur === null || compareNote(note, meilleur[0]) < 0) meilleur = essai;
        }
      }
      journal(ligne);
      if (indexCap % 4 === 3) await souffle();
    }
    for (const c of variantes) c.biais = biais;
    return [meilleur, variantes];
  };

  // Avec un denivele demande, la recherche se fait trois fois : routage
  // detourne des pentes, attire par elles, et neutre. Les boucles trouvees
  // sont mises en commun, car chaque orientation en trouve que les autres ne
  // voient pas : a 6 km du Technopole, la boucle la plus plate venait de la
  // recherche attiree par les pentes, et a 4,5 km la plus vallonnee de celle
  // qui les fuyait. « Le plus plat » et « le plus de denivele » choisissent
  // ainsi parmi les memes boucles.
  const rechercheComplete = async (cible, enTete, nTours = 1) => {
    let [meilleur, variantes] = await recherche(cible, enTete, nTours);
    for (const biais of outils ? outils.biaisComplementaires : []) {
      const [autre, autres] = await recherche(cible,
        `  recherche complementaire, routage ${libelleBiais(biais)}`, nTours, biais);
      variantes.push(...autres);
      if (autre !== null && (meilleur === null || compareNote(autre[0], meilleur[0]) < 0)) {
        meilleur = autre;
      }
    }
    return [meilleur, variantes];
  };

  let [meilleur, variantes] = await rechercheComplete(
    budget, `4/5 Recherche de la boucle (${caps} orientations x ${formes} formes)`);

  // Incapacite reelle : la meilleure boucle manque nettement la distance. On
  // cherche alors un parcours deux, trois... fois plus court, a refaire
  // autant de fois, et on garde le premier qui tient la tolerance. Un tour,
  // c'est le fichier entier, amorce comprise : « fais-le deux fois » doit
  // donner la distance annoncee.
  let tours = 1, cibleBoucle = budget;
  const incapable = (c) => c === null || c[1] < budget * (1 - MANQUE_TOURS)
                        || c[1] > budget * (1 + SURPLUS_TOURS);
  if (incapable(meilleur) && cibleM / 2 >= BOUCLE_MIN) {
    journal(`  aucune boucle unique ne tient ${km(cibleM)} km sans aller-retour`);
    for (let n = 2; n <= TOURS_MAX && cibleM / n >= BOUCLE_MIN; n++) {
      const cibleTour = cibleM / n - 2 * longueurAmorce;
      // L'amorce ne doit pas devenir l'essentiel de chaque tour.
      if (cibleTour < cibleM / n / 2) break;
      const [unTour, reserveTour] = await rechercheComplete(cibleTour,
        `  essai d'un parcours de ${km(cibleM / n)} km a faire ${n} fois`, n);
      if (unTour !== null && unTour[0][0] === 0) {
        [meilleur, variantes, tours, cibleBoucle] = [unTour, reserveTour, n, cibleTour];
        break;
      }
    }
  }

  let plafond;
  [meilleur, plafond] = recoursRepetition(meilleur, variantes, cibleBoucle,
                                          repetitionMax, journal, "boucle");
  if (meilleur === null) {
    throw new BoucleIntrouvable(
      "Aucune boucle sans aller-retour trouvée pour cette distance. Essaie une "
      + "distance un peu différente, un autre départ, ou des chemins moins "
      + "exigeants." + indiceDanger);
  }

  // Affinage d'un candidat, avec les poids de routage qui l'ont produit.
  const noterFinal = outils ? outils.noter(tours) : null;
  const affine = (candidat, reserveAffinage) => {
    if (outils) outils.oriente(candidat.biais || 0);
    const affine = affineBoucle(routeurCoeur, aretes, latN, lonN, indexCoeur, depart,
                                latDepart, lonDepart, cibleBoucle, tolerance, plafond,
                                candidat, reserveAffinage, noterFinal);
    if (affine !== candidat) affine.biais = candidat.biais;
    return affine;
  };

  const avant = meilleur;
  meilleur = affine(meilleur, variantes);
  if (meilleur !== avant) {
    journal(`  affinage : ${km(avant[1] + 2 * longueurAmorce)} km -> `
          + `${km(meilleur[1] + 2 * longueurAmorce)} km, repetition `
          + `${avant[2].toFixed(0)} -> ${meilleur[2].toFixed(0)} m, crochets `
          + `${viragesDe(avant[0]).toFixed(2)} -> ${viragesDe(meilleur[0]).toFixed(2)} par km`);
  }

  // Derniere verification, sur la geometrie et non sur le graphe : un aller
  // par la rue et un retour par le trottoir d'a cote restent deux aretes
  // distinctes, donc invisibles pour tout comptage base sur les identifiants.
  // Ce controle ne suppose rien de la cause, il regarde le dessin obtenu.
  const seuils = seuilsGeometriques(cibleBoucle);

  const reserve = variantes.filter((c) => !(c[1] && c[2] / c[1] > plafond));
  reserve.sort((a, b) => compareNote(a[0], b[0]));
  const { rendu, servie, epuisee } = serVariante(
    variante, meilleur, reserve, cibleBoucle, seuils, pointsDe,
    (c) => affine(c, null), signatureDe, outils ? margeRelief(cibleBoucle) : 0,
    outils ? outils.choix(tours) : null);
  const [choisi, doublement, bouclettes, choixRelief] = rendu;
  annonceDefauts(journal, "boucle", choisi !== meilleur && servie === 0,
                 doublement, bouclettes, seuils);
  annonceVariante(journal, "boucle", variante, servie, epuisee);
  meilleur = choisi;

  const [, longueur, repetee, trajet, nbSommets, cap] = meilleur;

  // 5. assemblage du trace -------------------------------------------------
  let noeuds = [];
  if (amorce.length) noeuds = polyligneDuTrajet(amorce, aretes);
  const boucle = polyligneDuTrajet(trajet, aretes);
  if (noeuds.length && boucle.length && noeuds[noeuds.length - 1] === boucle[0]) {
    noeuds.push(...boucle.slice(1));
  } else {
    noeuds.push(...boucle);
  }
  if (amorce.length) {
    const retour = polyligneDuTrajet(amorce, aretes).reverse();
    noeuds.push(...(noeuds[noeuds.length - 1] === retour[0] ? retour.slice(1) : retour));
  }

  const points = allege(noeuds.map((n) => [latN[n], lonN[n]]), maxPoints);
  // Le trace ne contient qu'un tour : c'est lui qu'on suit, et le resultat
  // dit combien de fois le faire.
  const distance = tours * (longueur + 2 * longueurAmorce);
  journal(`5/5 Trace retenu : `
        + (tours > 1 ? `parcours de ${km(distance / tours)} km a faire ${tours} `
                       + `fois, soit ${km(distance)} km` : `${km(distance)} km`)
        + `, ${repetee.toFixed(0)} m parcourus deux fois`
        + (doublement.longueur > 0
           ? `, ${doublement.longueur.toFixed(0)} m longeant une autre portion` : ""));

  return {
    points, distance, cible: cibleM, repetee,
    partRepetee: longueur ? repetee / longueur : 0.0,
    amorce: longueurAmorce, sommets: nbSommets, cap, accroche: ecartDepart,
    types: repartition(trajet, aretes, "etiquette"),
    qualites: repartition(trajet, aretes, "qualite")
      .map(([q, m]) => [LIBELLES_QUALITE[q] || q, m]),
    longueurBoucle: longueur, boucle: true, tours,
    // De combien les points poses ont du etre deplaces pour toucher une rue :
    // l'interface s'en sert pour replacer le marqueur, plutot que de laisser
    // croire que le parcours part de la ou on avait clique.
    deplaceDepart, deplaceArrivee,
    doublement: doublement.longueur, portionsDoublees: doublement.portions.length,
    bouclettes: bouclettes.longueur, nbBouclettes: bouclettes.nombre,
    variante: servie, variantesEpuisees: epuisee,
    relief: bilanRelief(objectif, terrain, points, tours, journal,
                        outils && reliefPossible(actif, outils, variantes, tours),
                        choixRelief),
  };
}

/**
 * Outils du denivele demande, pour une generation : la note des candidats,
 * l'orientation du routage et le choix final.
 */
function outilsRelief({ objectif, terrain, routeur, aretes, latN, lonN, amorce,
                        amorceArrivee }) {
  // Les amorces se courent quel que soit le candidat : leur denivele s'ajoute
  // a celui de chaque boucle pour comparer au total vise.
  const noeudsAmorces = [];
  if (amorce.length) {
    const aller = polyligneDuTrajet(amorce, aretes);
    noeudsAmorces.push(...aller, ...aller.slice().reverse());
  }
  if (amorceArrivee.length) noeudsAmorces.push(...polyligneDuTrajet(amorceArrivee, aretes));
  const pointsDeNoeuds = (noeuds) => noeuds.map((n) => [latN[n], lonN[n]]);
  const monteeAmorces = noeudsAmorces.length
    ? monteePoints(terrain, pointsDeNoeuds(noeudsAmorces)) : 0;

  const montees = new WeakMap();
  const montee = (trajet) => {
    let m = montees.get(trajet);
    if (m === undefined) {
      m = monteePoints(terrain, pointsDeNoeuds(polyligneDuTrajet(trajet, aretes)))
        + monteeAmorces;
      montees.set(trajet, m);
    }
    return m;
  };

  // Poids de routage : les poids d'origine, ou rencheris / allégés selon la
  // pente. Calcules une fois, a la premiere demande.
  const poidsBase = routeur.poids;
  let raideur = null;
  const poids = new Map([[0, poidsBase]]);
  const oriente = (biais) => {
    if (!poids.has(biais)) {
      raideur = raideur || raideurs(terrain, aretes, latN, lonN);
      poids.set(biais, Float64Array.from(poidsBase, (p, i) => (biais > 0
        ? p * (1 + POIDS_PENTE * raideur[i]) : p / (1 + POIDS_PENTE * raideur[i]))));
    }
    routeur.poids = poids.get(biais);
  };

  // Le denivele vise vaut pour la sortie entiere : a refaire deux fois, un
  // tour en porte la moitie.
  const viseParTour = (tours) => (objectif.mode === "cible"
    ? { mode: "cible", cible: objectif.cible / tours } : objectif);
  // Premiere recherche orientee dans le sens demande ; les deux autres
  // completent la reserve.
  const ordre = objectif.mode === "plat" ? [1, 0, -1]
    : objectif.mode === "max" ? [-1, 0, 1] : [0, -1, 1];

  return {
    terrain,
    biaisInitial: ordre[0],
    biaisComplementaires: ordre.slice(1),
    oriente,
    montee,
    noter: (tours) => (note, trajet) => {
      if (note[0] !== 0) return note;
      return noteAvecRelief(note, termeRelief(viseParTour(tours), montee(trajet)));
    },
    // Ce qui sert au choix final, au metre pres cette fois (la note procede
    // par paliers de cinq metres) : l'ecart d'un candidat a la demande, plus
    // petit valant mieux, et son denivele pour la sortie entiere.
    choix: (tours) => {
      const vise = viseParTour(tours);
      return {
        terme: (candidat) => {
          const m = montee(candidat[3]);
          return vise.mode === "plat" ? m : vise.mode === "max" ? -m : Math.abs(m - vise.cible);
        },
        montee: (candidat) => montee(candidat[3]) * tours,
      };
    },
  };
}

/** Ce que fait un biais de routage, pour le journal. */
const libelleBiais = (biais) => (biais > 0 ? "detourne des pentes"
  : biais < 0 ? "attire par les pentes" : "sans orientation");

/**
 * Ce que l'interface affiche du denivele demande, et ce que le moteur en a
 * fait. `choix` vient de choixSelonRelief : la plage de denivele des boucles
 * acceptables, et leur nombre.
 */
function bilanRelief(objectif, terrain, points, tours, journal, possible = null,
                     choix = null) {
  if (!objectif) return null;
  if (!terrain) return { ...objectif, obtenu: null, ignore: true };
  const obtenu = Math.round(monteePoints(terrain, points) * tours);
  // L'eventail se mesure sur les trajets du graphe, le chiffre annonce sur le
  // trace final : ils different d'un ou deux metres. Le chiffre annonce prend
  // la place de celui de la boucle choisie, pour que « la plus plate » soit
  // bien le bas de l'eventail affiche.
  let plage = null;
  if (choix) {
    const remplace = (m) => (m === choix.montee ? obtenu : m);
    plage = [Math.min(remplace(choix.plage[0]), obtenu),
             Math.max(remplace(choix.plage[1]), obtenu)];
  }
  journal(`  denivele positif du trace : ${obtenu} m`
        + (objectif.mode === "cible" ? ` (vise : ${objectif.cible} m)`
           : objectif.mode === "plat" ? " (le plus plat possible)"
           : " (le plus de denivele possible)")
        + (plage ? `, de ${plage[0]} a ${plage[1]} m parmi les ${choix.acceptables} `
                   + "boucles acceptables" : "")
        + (possible !== null && possible !== obtenu
           ? `, ${possible} m au mieux parmi toutes les boucles de cette distance` : ""));
  return { ...objectif, obtenu, possible, plage,
           acceptables: choix ? choix.acceptables : null, ignore: false };
}

/**
 * Denivele le plus favorable parmi tous les candidats a la bonne distance,
 * qu'ils aient ou non ete ecartes pour leur dessin (aller-retour, rue longee
 * deux fois). L'interface s'en sert pour dire, le cas echeant, qu'une boucle
 * plus conforme au relief demande existe, mais qu'elle a ete refusee pour sa
 * qualite : sans cela, « le plus de denivele » qui rend autant que « le plus
 * plat » passe pour une panne.
 */
function reliefPossible(objectif, outils, candidats, tours) {
  let retenu = null;
  for (const c of candidats) {
    if (c[0][0] !== 0) continue;
    const m = outils.montee(c[3]) * tours;
    if (retenu === null
        || (objectif.mode === "max" ? m > retenu
          : objectif.mode === "plat" ? m < retenu
          : Math.abs(m - objectif.cible) < Math.abs(retenu - objectif.cible))) {
      retenu = m;
    }
  }
  return retenu === null ? null : Math.round(retenu);
}

/** Dit quelle boucle est servie quand on en demande une autre. */
function annonceVariante(journal, quoi, demandee, servie, epuisee) {
  if (!demandee) return;
  if (epuisee) {
    journal(`  plus d'autre ${quoi} vraiment differente avec ces reglages : `
          + `la proposition ${servie + 1} est la derniere`);
  } else {
    journal(`  proposition ${servie + 1} : la meilleure ${quoi} qui ne ressemble `
          + "a aucune des precedentes");
  }
}

function traceVersArrivee({
  routeur, aretes, latN, lonN, indexCoeur, depart, noeudArrivee, departLL,
  arriveeLL, cibleM, amorce, amorceArrivee, longueurAmorce,
  longueurAmorceArrivee, iterations, tolerance, repetitionMax, maxPoints,
  ecartDepart, journal, deplaceDepart = 0, deplaceArrivee = 0, indiceDanger = "",
  outils = null, objectif = null, variante = 0, pointsDe, signatureDe,
}) {
  const budget = cibleM - longueurAmorce - longueurAmorceArrivee;

  routeur.nouvellesPenalites();
  const direct = routeur.plusCourtChemin(depart, noeudArrivee);
  if (direct === null) {
    throw new BoucleIntrouvable(
      "Aucun itinéraire praticable ne relie le départ à l'arrivée." + indiceDanger);
  }
  const minimum = routeur.longueurTrajet(direct[1]);
  const totalMinimum = minimum + longueurAmorce + longueurAmorceArrivee;
  if (budget < minimum * 0.98) {
    throw new BoucleIntrouvable(
      `Distance trop courte : le plus court chemin praticable entre ces deux `
      + `points fait déjà ${km(totalMinimum).replace(".", ",")} km.`);
  }

  journal(`4/5 Recherche du parcours (plus court chemin : ${km(totalMinimum)} km)`);
  const noter = outils ? outils.noter(1) : null;
  const explore = (biais, variantes) => {
    if (outils) outils.oriente(biais);
    let meilleur = null;
    for (const nombre of POINTS_DE_PASSAGE) {
      let ligne = `  ${nombre} point(s) de passage :`;
      for (const [cote, libelle] of [[1.0, "gauche"], [-1.0, "droite"]]) {
        const essai = chercheTrajet(routeur, aretes, latN, lonN, indexCoeur, depart,
                                    noeudArrivee, departLL, arriveeLL, budget,
                                    nombre, cote, iterations, tolerance, variantes,
                                    noter);
        if (essai === null) { ligne += `  ${libelle} : -`; continue; }
        const [note, longueur, repetee] = essai;
        const part = longueur ? repetee / longueur : 1.0;
        ligne += `  ${libelle} : ${km(longueur + longueurAmorce + longueurAmorceArrivee)}`
               + ` km / ${(part * 100).toFixed(0)} %`;
        if (part > repetitionMax) continue;
        if (meilleur === null || compareNote(note, meilleur[0]) < 0) meilleur = essai;
      }
      journal(ligne);
    }
    for (const c of variantes) if (c.biais === undefined) c.biais = biais;
    return meilleur;
  };

  // Avec un denivele demande, trois recherches mises en commun, comme pour
  // une boucle.
  const variantes = [];
  let meilleur = explore(outils ? outils.biaisInitial : 0, variantes);
  for (const biais of outils ? outils.biaisComplementaires : []) {
    journal(`  recherche complementaire, routage ${libelleBiais(biais)}`);
    const autre = explore(biais, variantes);
    if (autre !== null && (meilleur === null || compareNote(autre[0], meilleur[0]) < 0)) {
      meilleur = autre;
    }
  }

  let plafond;
  [meilleur, plafond] = recoursRepetition(meilleur, variantes, budget,
                                          repetitionMax, journal, "parcours");
  if (meilleur === null) {
    throw new BoucleIntrouvable(
      "Aucun parcours sans aller-retour trouvé pour cette distance entre ces "
      + "deux points. Essaie une distance différente." + indiceDanger);
  }

  const affine = (candidat, reserveAffinage) => {
    if (outils) outils.oriente(candidat.biais || 0);
    const affine = affineTrajet(routeur, aretes, latN, lonN, indexCoeur, depart,
                                noeudArrivee, departLL, arriveeLL, budget, tolerance,
                                plafond, candidat, reserveAffinage, noter);
    if (affine !== candidat) affine.biais = candidat.biais;
    return affine;
  };
  meilleur = affine(meilleur, variantes);

  // Meme controle geometrique que pour les boucles : un parcours d'un point a
  // un autre peut tout aussi bien longer une portion de lui-meme, par la rue a
  // l'aller et le trottoir au retour.
  const seuils = seuilsGeometriques(cibleM);

  const reserve = variantes.filter((c) => !(c[1] && c[2] / c[1] > plafond));
  reserve.sort((a, b) => compareNote(a[0], b[0]));
  const { rendu, servie, epuisee } = serVariante(
    variante, meilleur, reserve, budget, seuils, pointsDe,
    (c) => affine(c, null), signatureDe, outils ? margeRelief(budget) : 0,
    outils ? outils.choix(1) : null);
  const [choisi, doublement, bouclettes, choixRelief] = rendu;
  annonceDefauts(journal, "parcours", choisi !== meilleur && servie === 0,
                 doublement, bouclettes, seuils);
  annonceVariante(journal, "parcours", variante, servie, epuisee);
  meilleur = choisi;

  const [, longueur, repetee, trajet, nombre] = meilleur;

  let noeuds = amorce.length ? polyligneDuTrajet(amorce, aretes) : [];
  const coeurTrace = polyligneDuTrajet(trajet, aretes);
  noeuds.push(...(noeuds.length && noeuds[noeuds.length - 1] === coeurTrace[0]
                  ? coeurTrace.slice(1) : coeurTrace));
  if (amorceArrivee.length) {
    const fin = polyligneDuTrajet(amorceArrivee, aretes).reverse();
    noeuds.push(...(noeuds[noeuds.length - 1] === fin[0] ? fin.slice(1) : fin));
  }

  const points = allege(noeuds.map((n) => [latN[n], lonN[n]]), maxPoints);
  const distance = longueur + longueurAmorce + longueurAmorceArrivee;
  journal(`5/5 Parcours retenu : ${km(distance)} km, ${repetee.toFixed(0)} m parcourus deux fois`
        + (doublement.longueur > 0
           ? `, ${doublement.longueur.toFixed(0)} m longeant une autre portion` : ""));

  return {
    points, distance, cible: cibleM, repetee,
    partRepetee: longueur ? repetee / longueur : 0.0,
    amorce: longueurAmorce + longueurAmorceArrivee,
    sommets: nombre, cap: 0.0, accroche: ecartDepart,
    types: repartition(trajet, aretes, "etiquette"),
    qualites: repartition(trajet, aretes, "qualite")
      .map(([q, m]) => [LIBELLES_QUALITE[q] || q, m]),
    longueurBoucle: longueur, boucle: false, tours: 1,
    // De combien les points poses ont du etre deplaces pour toucher une rue :
    // l'interface s'en sert pour replacer le marqueur, plutot que de laisser
    // croire que le parcours part de la ou on avait clique.
    deplaceDepart, deplaceArrivee,
    doublement: doublement.longueur, portionsDoublees: doublement.portions.length,
    bouclettes: bouclettes.longueur, nbBouclettes: bouclettes.nombre,
    variante: servie, variantesEpuisees: epuisee,
    relief: bilanRelief(objectif, outils ? outils.terrain : null, points, 1, journal,
                        outils && reliefPossible(objectif, outils, variantes, 1),
                        choixRelief),
  };
}

// Rend la main au fil d'execution pour que les messages d'avancement
// parviennent a l'interface pendant le calcul.
const souffle = () => new Promise((r) => setTimeout(r, 0));
