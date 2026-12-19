// Lecture des saisies, mise en forme, lien de partage.
//
// Une virgule decimale lue comme un separateur, et 4,5 km deviennent 45 ; un
// lien abime, et un calcul part sur des valeurs inventees. Ces erreurs-la ne
// se voient pas dans un navigateur de developpeur, qui tape « 4.5 » : elles
// doivent se voir ici.
import test from "node:test";
import assert from "node:assert/strict";

import {
  lisDistance, lisDenivele, formatKm, libelleType, fragmentLien, litFragment,
  messageDenivele, DISTANCE_MIN, DISTANCE_MAX, DENIVELE_MAX,
} from "../docs/js/saisie.js";

test("la distance se lit a la francaise comme a l'anglaise", () => {
  assert.deepEqual(lisDistance("4,5"), { km: 4.5 });
  assert.deepEqual(lisDistance("4.5"), { km: 4.5 });
  assert.deepEqual(lisDistance(" 7 "), { km: 7 });
  assert.deepEqual(lisDistance("10 km"), { km: 10 });
  assert.deepEqual(lisDistance("12km"), { km: 12 });
  assert.deepEqual(lisDistance("21,1"), { km: 21.1 });
  // Arrondi au dixieme : le moteur ne vise pas le metre pres.
  assert.deepEqual(lisDistance("5,04"), { km: 5 });
});

test("une distance fausse est refusee avec un message qui dit quoi faire", () => {
  for (const faux of ["", "   ", "abc", "4,5,6", "-3", "5 miles", "1e3"]) {
    const lu = lisDistance(faux);
    assert.ok(lu.erreur, `« ${faux} » devrait etre refuse`);
    assert.equal(lu.km, undefined);
    assert.match(lu.erreur, /km|kilomètres|chiffres/);
  }
  assert.match(lisDistance(String(DISTANCE_MIN - 0.5)).erreur, /au moins/);
  assert.match(lisDistance(String(DISTANCE_MAX + 1)).erreur, /au plus/);
  assert.deepEqual(lisDistance(String(DISTANCE_MAX)), { km: DISTANCE_MAX });
});

test("le denivele vise se lit en metres, avec ou sans unite", () => {
  assert.deepEqual(lisDenivele("150"), { metres: 150 });
  assert.deepEqual(lisDenivele("150 m"), { metres: 150 });
  assert.deepEqual(lisDenivele("150m D+"), { metres: 150 });
  assert.deepEqual(lisDenivele("0"), { metres: 0 });
  assert.ok(lisDenivele("").erreur);
  assert.ok(lisDenivele("beaucoup").erreur);
  assert.ok(lisDenivele("-20").erreur);
  assert.match(lisDenivele(String(DENIVELE_MAX + 1)).erreur, /au plus/);
});

test("mise en forme : virgule decimale et libelles de voie en francais", () => {
  assert.equal(formatKm(7123), "7,12 km");
  assert.equal(formatKm(7000, 1), "7,0 km");
  assert.equal(libelleType("footway"), "chemin piéton ou trottoir");
  assert.equal(libelleType("residential"), "rue de quartier");
  assert.equal(libelleType("steps"), "escalier");
  // Un type inconnu reste lisible tel quel plutot que de disparaitre.
  assert.equal(libelleType("bus_guideway"), "bus_guideway");
});

test("le lien de partage restitue exactement les reglages", () => {
  const reglages = {
    depart: [48.358412, -4.569634], arrivee: [48.36, -4.56], km: 12.5,
    niveau: "tolerant", relief: { mode: "cible", cible: 240 }, variante: 2,
  };
  const fragment = fragmentLien(reglages);
  assert.match(fragment, /^#d=48\.35841,-4\.56963&a=48\.36000,-4\.56000&km=12\.5/);
  const relu = litFragment(fragment);
  assert.deepEqual(relu, {
    depart: [48.35841, -4.56963], arrivee: [48.36, -4.56], km: 12.5,
    niveau: "tolerant", relief: { mode: "cible", cible: 240 }, variante: 2,
  });
});

test("un lien minimal donne les reglages par defaut", () => {
  const fragment = fragmentLien({ depart: [47, 5], km: 7 });
  assert.equal(fragment, "#d=47.00000,5.00000&km=7");
  assert.deepEqual(litFragment(fragment), {
    depart: [47, 5], arrivee: null, km: 7, niveau: "normal",
    relief: { mode: "libre" }, variante: 0,
  });
  // Le mode « le plus plat » voyage sans valeur.
  const plat = litFragment(fragmentLien({ depart: [47, 5], km: 7, relief: { mode: "plat" } }));
  assert.deepEqual(plat.relief, { mode: "plat" });
});

test("un lien abime ne lance aucun calcul sur des valeurs inventees", () => {
  for (const abime of ["", "#", "#km=7", "#d=47,5", "#d=95,5&km=7", "#d=47,5,3&km=7",
                       "#d=47,5&km=abc", "#d=47,5&km=500", "#d=47,5&a=1000,2&km=7",
                       "#d=x,y&km=7"]) {
    assert.equal(litFragment(abime), null, `« ${abime} » devrait etre refuse`);
  }
  // Ce qui est inconnu ou hors bornes retombe sur une valeur sure.
  const lu = litFragment("#d=47,5&km=7&n=extreme&r=vertical&v=9999");
  assert.equal(lu.niveau, "normal");
  assert.deepEqual(lu.relief, { mode: "libre" });
  assert.equal(lu.variante, 50);
  // Un denivele cible illisible annule la contrainte plutot que d'en inventer une.
  assert.deepEqual(litFragment("#d=47,5&km=7&r=cible&dp=haut").relief, { mode: "libre" });
});

// --- denivele demande ---------------------------------------------------------

test("denivele : quand le terrain ne laisse pas le choix, le bilan le dit", () => {
  // Le cas releve en visite : 4,5 km au Technopole, trois reglages, une
  // seule et meme boucle. Sans explication, ca passe pour une panne.
  const etroite = messageDenivele({ mode: "max", obtenu: 34, possible: 47, plage: [31, 36],
                                    acceptables: 10, ignore: false }, 34, 4520);
  assert.match(etroite, /class="alerte"/);
  assert.match(etroite, /de 31 à 36 m/);
  assert.match(etroite, /n'y change presque rien/);
  assert.match(etroite, /change la distance ou déplace le départ/);
  assert.match(etroite, /4,5 km/);

  const seule = messageDenivele({ mode: "plat", obtenu: 12, possible: 92, plage: [12, 12],
                                  acceptables: 1, ignore: false }, 12, 8280);
  assert.match(seule, /une seule boucle de 8,3 km/);
  assert.match(seule, /ne peut pas y être choisi/);

  // D'un point a un autre, c'est un parcours ; et la distance demandee
  // s'ecrit comme on l'a tapee.
  const trajet = messageDenivele({ mode: "max", obtenu: 76, possible: 76, plage: [76, 76],
                                   acceptables: 1, ignore: false }, 76, 10000, false);
  assert.match(trajet, /un seul parcours de 10 km/);
  assert.match(trajet, /déplace le départ ou l'arrivée/);
  assert.doesNotMatch(trajet, /boucle|10,0/);
});

test("denivele : un vrai choix est explique avec l'eventail des boucles", () => {
  const plat = messageDenivele({ mode: "plat", obtenu: 31, possible: 29, plage: [29, 57],
                                 acceptables: 23, ignore: false }, 31, 4610);
  assert.match(plat, /class="info-bloc"/);
  assert.match(plat, /La plus plate des boucles de 4,6 km/);
  assert.match(plat, /de 29 à 57 m/);
  assert.doesNotMatch(plat, /écartée/, "deux metres de mieux ne valent pas une mise en garde");

  // Une boucle bien plus vallonnee existe, mais mal dessinee : on la nomme.
  const max = messageDenivele({ mode: "max", obtenu: 57, possible: 120, plage: [29, 57],
                                acceptables: 23, ignore: false }, 57, 4480);
  assert.match(max, /La plus vallonnée/);
  assert.match(max, /Une boucle plus vallonnée existe \(120 m\)/);
});

test("denivele : une cible proche, lointaine ou hors d'atteinte", () => {
  const proche = messageDenivele({ mode: "cible", cible: 100, obtenu: 98, possible: 98,
                                   plage: [67, 98], acceptables: 25 }, 98, 10410);
  assert.match(proche, /Proche du dénivelé visé \(−2 m\)/);

  const loin = messageDenivele({ mode: "cible", cible: 200, obtenu: 98, possible: 98,
                                 plage: [67, 98], acceptables: 25 }, 98, 10410);
  assert.match(loin, /montent de 67 à 98 m/);
  assert.match(loin, /la plus proche des 200 m visés/);
  assert.match(loin, /Pour davantage/);

  const bloque = messageDenivele({ mode: "cible", cible: 100, obtenu: 34, possible: 47,
                                   plage: [31, 36], acceptables: 10 }, 34, 4520);
  assert.match(bloque, /n'approche les 100 m visés/);
});

test("denivele : relief illisible, ou aucune demande", () => {
  assert.equal(messageDenivele(null, 40, 5000), "");
  assert.match(messageDenivele({ mode: "max", obtenu: null, ignore: true }, 40, 5000),
               /n'a pas été pris en compte/);
  // Un bilan sans plage (version precedente du moteur) reste lisible.
  assert.match(messageDenivele({ mode: "plat", obtenu: 30, possible: 30 }, 30, 5000),
               /Choisie pour monter le moins possible/);
});
