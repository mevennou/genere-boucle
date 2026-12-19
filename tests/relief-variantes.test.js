// Denivele demande et « autre boucle ».
//
// Deux promesses faites a l'ecran, qu'un test doit tenir a la place du
// visiteur : « le plus plat » monte moins que « le plus de denivele », et
// « autre boucle » montre vraiment autre chose — toujours la meme autre
// chose, puisqu'un lien partage doit redonner la meme proposition.
//
// Le reseau est l'extraction reelle de Brest (brest-ouest.json.gz) ; le
// relief, un terrain fabrique dont on connait chaque altitude : deux collines
// et une pente douce vers le nord.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { genere, monteePoints, objectifRelief, ressemble, choisitTracePropre, sansDoublons }
  from "../docs/js/moteur.js";
import { termeRelief, noteAvecRelief, compareNote, viragesDe } from "../docs/js/boucle.js";
import { Terrain, chargeTerrain, altitudeEn, pixelMonde, profil } from "../docs/js/altitude.js";

const ICI = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(gunzipSync(
  readFileSync(join(ICI, "fixtures", "brest-ouest.json.gz"))));

const metres = (lat1, lon1, lat2, lon2) => Math.hypot(
  (lat2 - lat1) * 111320, (lon2 - lon1) * 111320 * Math.cos(lat1 * Math.PI / 180));
function altitude(lat, lon) {
  const colline1 = 75 * Math.exp(-(metres(lat, lon, 48.3665, -4.5560) ** 2) / (2 * 700 ** 2));
  const colline2 = 55 * Math.exp(-(metres(lat, lon, 48.3500, -4.5900) ** 2) / (2 * 550 ** 2));
  return 20 + colline1 + colline2 + Math.max(0, (lat - 48.33) * 111320) * 0.006;
}
const terrain = { zoom: 13, altitude };

const source = (avecRelief = true) => ({
  reseau: async () => fixture.voies,
  itineraires: async () => new Set(fixture.balises),
  barrieres: async () => [],
  ...(avecRelief ? { relief: async () => terrain } : {}),
});
const TECHNOPOLE = { lat: 48.3584, lon: -4.5696 };
const lance = (options) => genere({ ...TECHNOPOLE, cibleM: 10000, source: source(),
                                    journal: () => {}, ...options });

// --- note -------------------------------------------------------------------

test("le terme de relief range les boucles dans le sens demande", () => {
  assert.ok(termeRelief({ mode: "plat" }, 20) < termeRelief({ mode: "plat" }, 80));
  assert.ok(termeRelief({ mode: "max" }, 80) < termeRelief({ mode: "max" }, 20));
  const cible = { mode: "cible", cible: 150 };
  assert.ok(termeRelief(cible, 148) < termeRelief(cible, 100));
  assert.ok(termeRelief(cible, 160) < termeRelief(cible, 220));
  // Par paliers : trois metres d'ecart ne departagent pas deux boucles.
  assert.equal(termeRelief(cible, 148), termeRelief(cible, 151));
});

test("le relief ne rachete ni une distance manquee ni un aller-retour", () => {
  // Hors tolerance de distance : la note ne change pas.
  const horsTolerance = [1, 0.12, 0, 0.5];
  assert.deepEqual(noteAvecRelief(horsTolerance, -40), horsTolerance);
  // Dans la tolerance : repetition d'abord, relief ensuite, distance apres.
  const propre = noteAvecRelief([0, 0, 6, 0.4], 3);
  const repete = noteAvecRelief([0, 4, 0, 0.4], -10);
  assert.ok(compareNote(propre, repete) < 0, "un aller-retour de 2 % reste rédhibitoire");
  // Un demi pour cent de repetition ne pese plus face au relief demande.
  const unPeu = noteAvecRelief([0, 1, 0, 0.4], 2);
  const rien = noteAvecRelief([0, 0, 0, 0.4], 5);
  assert.ok(compareNote(unPeu, rien) < 0);
  assert.equal(viragesDe(propre), 0.4, "les virages restent le dernier critere");
});

test("objectif de relief : les reglages sans contrainte n'en creent pas", () => {
  assert.equal(objectifRelief(null), null);
  assert.equal(objectifRelief({ mode: "libre" }), null);
  assert.equal(objectifRelief({ mode: "cible", cible: "abc" }), null);
  assert.deepEqual(objectifRelief({ mode: "cible", cible: "150" }), { mode: "cible", cible: 150 });
  assert.deepEqual(objectifRelief({ mode: "max", cible: 12 }), { mode: "max" });
});

// --- choix du trace ----------------------------------------------------------

test("sans marge, le moins defectueux ; avec marge, le mieux note qui la tient", () => {
  // Trois candidats, dans l'ordre de leurs notes. Chacun est une ligne droite
  // parcourue a l'aller puis, quelques metres a cote, au retour sur `longe`
  // metres : de quoi fabriquer une portion longee de longueur connue.
  const fabrique = (longe) => [[0, 0, 0, 0], 5000, 0, [], longe];
  const pointsDe = (candidat) => {
    const longe = candidat[4], pas = 10, points = [];
    for (let d = 0; d <= 2500; d += pas) points.push([47 + d / 111320, 5]);
    for (let d = 2500; d >= 0; d -= pas) {
      const decale = d <= longe ? 8 : 400;
      points.push([47 + d / 111320, 5 + decale / 111320 / Math.cos(47 * Math.PI / 180)]);
    }
    return points;
  };
  // Mesurees : environ 730, 530 et 170 m de portion longee.
  const [a, c, b] = [fabrique(400), fabrique(300), fabrique(120)];
  const seuils = { doublement: 30, bouclettes: 60 };
  assert.equal(choisitTracePropre(a, [c, b], 5000, seuils, pointsDe, 10)[0], b,
    "sans marge, le trace qui longe le moins, comme toujours");
  assert.equal(choisitTracePropre(a, [c, b], 5000, seuils, pointsDe, 10, 1000)[0], a,
    "avec une large marge, le mieux note");
  assert.equal(choisitTracePropre(a, [c, b], 5000, seuils, pointsDe, 10, 400)[0], c,
    "le premier, dans l'ordre des notes, qui tient la marge");
});

test("chaque trace ne compte qu'une fois, dans l'ordre recu", () => {
  const a = [[0], 1000, 0, [1, 2, 3]], copie = [[0], 1000, 0, [1, 2, 3]];
  const b = [[0], 1000, 0, [1, 2, 4]];
  assert.deepEqual(sansDoublons([a, b, copie, b]), [a, b]);
});

test("avec un denivele demande, le relief choisit parmi les boucles acceptables", () => {
  // Candidats fabriques : une ligne droite aller-retour, ecartee de 400 m au
  // retour, donc sans portion longee : tous nets. Le denivele de chacun est
  // donne a la main, la repetition aussi.
  const fabrique = (montee, repetee, aretes) =>
    Object.assign([[0, 0, 0, 0], 5000, repetee, aretes], { montee });
  const pointsDe = () => {
    const points = [];
    for (let d = 0; d <= 2500; d += 10) points.push([47 + d / 111320, 5]);
    for (let d = 2500; d >= 0; d -= 10) {
      points.push([47 + d / 111320, 5 + 400 / 111320 / Math.cos(47 * Math.PI / 180)]);
    }
    return points;
  };
  const seuils = { doublement: 30, bouclettes: 60 };
  const premier = fabrique(30, 20, [1]);
  const copie = fabrique(30, 20, [1]);
  const vallonne = fabrique(80, 60, [2]);        // 40 m de repetition en plus : admis
  const tropRepete = fabrique(150, 200, [3]);   // 180 m de plus : ecarte
  const relief = (sens) => ({ terme: (c) => sens * c.montee, montee: (c) => c.montee });

  const max = choisitTracePropre(premier, [copie, vallonne, tropRepete], 5000, seuils,
                                 pointsDe, 10, 0, relief(-1));
  assert.equal(max[0], vallonne, "le plus vallonne des acceptables, pas le premier note");
  assert.deepEqual(max[3], { plage: [30, 80], acceptables: 2, montee: 80 },
    "la copie ne compte pas, la boucle trop repetee non plus");

  const plat = choisitTracePropre(premier, [copie, vallonne, tropRepete], 5000, seuils,
                                  pointsDe, 10, 0, relief(1));
  assert.equal(plat[0], premier);
  // Sans relief, rien ne change : le premier trace net.
  assert.equal(choisitTracePropre(premier, [vallonne], 5000, seuils, pointsDe, 10)[0], premier);
  assert.equal(choisitTracePropre(premier, [vallonne], 5000, seuils, pointsDe, 10).length, 3);
});

// --- denivele demande ----------------------------------------------------------

test("« le plus plat » monte moins que « le plus de denivele »", async () => {
  const plat = await lance({ relief: { mode: "plat" } });
  const max = await lance({ relief: { mode: "max" } });
  assert.ok(plat.relief && max.relief && !plat.relief.ignore && !max.relief.ignore);
  assert.ok(plat.relief.obtenu + 20 < max.relief.obtenu,
    `plat ${plat.relief.obtenu} m, max ${max.relief.obtenu} m`);
  for (const r of [plat, max]) {
    assert.ok(r.distance >= 10000 * 0.99 && r.distance <= 10000 * 1.05,
      `la distance reste tenue : ${r.distance.toFixed(0)} m`);
  }
  // Le chiffre annonce est celui du trace rendu, mesure comme le profil.
  assert.equal(max.relief.obtenu, Math.round(monteePoints(terrain, max.points)));
});

test("sur une boucle courte aussi, les reglages de denivele changent la boucle", async () => {
  // Le cas releve en visite : 4,5 km au Technopole rendaient 34 m dans les
  // trois modes. Les recherches sont maintenant mises en commun, et les
  // copies d'une meme boucle ne remplissent plus la fenetre examinee.
  for (const cibleM of [4500, 6000]) {
    const plat = await lance({ cibleM, relief: { mode: "plat" } });
    const max = await lance({ cibleM, relief: { mode: "max" } });
    assert.ok(plat.relief.obtenu + 15 < max.relief.obtenu,
      `${cibleM} m : plat ${plat.relief.obtenu} m, max ${max.relief.obtenu} m`);
    for (const r of [plat, max]) {
      assert.ok(r.distance >= cibleM * 0.99 && r.distance <= cibleM * 1.05,
        `la distance reste tenue : ${r.distance.toFixed(0)} m`);
      // L'eventail annonce encadre la boucle servie, qui en est le bord
      // demande : la plus plate en bas, la plus vallonnee en haut.
      const [bas, haut] = r.relief.plage;
      assert.ok(bas <= haut && r.relief.acceptables >= 1);
      assert.equal(r.relief.obtenu, r === plat ? bas : haut,
        `${r.relief.obtenu} m, eventail [${bas}, ${haut}]`);
    }
  }
});

test("un denivele vise rapproche la boucle de la valeur demandee", async () => {
  const plat = await lance({ relief: { mode: "plat" } });
  const vise = 80;
  const cible = await lance({ relief: { mode: "cible", cible: vise } });
  assert.ok(Math.abs(cible.relief.obtenu - vise) < Math.abs(plat.relief.obtenu - vise),
    `vise ${vise} m : obtenu ${cible.relief.obtenu} m, contre ${plat.relief.obtenu} m au plus plat`);
  assert.equal(cible.relief.cible, vise);
  assert.equal(typeof cible.relief.possible, "number");
});

test("sans relief lisible, le denivele demande est ignore et le dit", async () => {
  const r = await genere({ ...TECHNOPOLE, cibleM: 6000, journal: () => {},
                           relief: { mode: "max" },
                           source: { ...source(false), relief: async () => null } });
  assert.equal(r.relief.ignore, true);
  assert.equal(r.relief.obtenu, null);
});

test("sans denivele demande, le relief n'est meme pas telecharge", async () => {
  let demande = false;
  const r = await genere({ ...TECHNOPOLE, cibleM: 6000, journal: () => {},
                           source: { ...source(false),
                                     relief: async () => { demande = true; return terrain; } } });
  assert.equal(demande, false);
  assert.equal(r.relief, null);
});

// --- autre boucle -----------------------------------------------------------------

test("« autre boucle » montre un autre dessin, toujours le meme", async () => {
  const premiere = await lance({ cibleM: 6000 });
  const seconde = await lance({ cibleM: 6000, variante: 1 });
  const encore = await lance({ cibleM: 6000, variante: 1 });
  assert.equal(premiere.variante, 0);
  assert.equal(seconde.variante, 1);
  assert.deepEqual(encore.points, seconde.points, "meme demande, meme proposition");

  // Les deux dessins se distinguent vraiment : moins de la moitie de cases
  // de 50 m en commun.
  const cases = (points) => new Set(points.map(([lat, lon]) =>
    `${Math.floor(lat * 111320 / 50)}:${Math.floor(lon * 111320 * Math.cos(lat * Math.PI / 180) / 50)}`));
  assert.ok(!ressemble(cases(premiere.points), cases(seconde.points)));

  // Une variante tient la distance aussi bien que la premiere.
  assert.ok(seconde.distance >= 6000 * 0.99 && seconde.distance <= 6000 * 1.05);
});

test("quand les propositions s'epuisent, la derniere est servie et c'est dit", async () => {
  const loin = await lance({ cibleM: 6000, variante: 40 });
  assert.equal(loin.variantesEpuisees, true);
  assert.ok(loin.variante < 40);
  assert.ok(loin.points.length > 10);
});

// --- relief d'une zone ------------------------------------------------------------

test("la mosaique de terrain lit les memes altitudes que le profil", async () => {
  const tuileDe = (x, y, zoom) => {
    // Une altitude qui depend de la position : une erreur de tuile ou d'axe se
    // verrait aussitot.
    const tuile = new Float32Array(256 * 256);
    for (let i = 0; i < tuile.length; i++) tuile[i] = (x % 7) * 100 + (y % 5) * 10 + (i % 256) / 256 + zoom;
    return tuile;
  };
  const chargees = [];
  const chargeur = async (x, y, zoom) => { chargees.push(`${zoom}/${x}/${y}`); return tuileDe(x, y, zoom); };
  const zone = await chargeTerrain(48.36, -4.57, 3000, { chargeur });
  assert.ok(zone instanceof Terrain);
  assert.equal(zone.zoom, 13);
  const tuiles = new Map(chargees.map((cle) => {
    const [z, x, y] = cle.split("/").map(Number);
    return [cle, tuileDe(x, y, z)];
  }));
  for (const [lat, lon] of [[48.36, -4.57], [48.371, -4.551], [48.349, -4.592]]) {
    assert.equal(zone.altitude(lat, lon), altitudeEn(lat, lon, tuiles));
  }
  // Hors de la zone chargee : pas d'altitude inventee.
  assert.equal(zone.altitude(48.6, -4.57), null);
});

test("une grande zone descend de zoom plutot que de telecharger des centaines de tuiles", async () => {
  let nombre = 0;
  const chargeur = async () => { nombre++; return new Float32Array(256 * 256); };
  const zone = await chargeTerrain(48.36, -4.57, 20000, { chargeur });
  assert.ok(zone.zoom < 13, `zoom ${zone.zoom}`);
  assert.ok(nombre <= 30, `${nombre} tuiles`);
  // Rien de lisible : null, et le moteur ignorera le denivele en le disant.
  assert.equal(await chargeTerrain(48.36, -4.57, 3000, { chargeur: async () => null }), null);
});

test("le profil donne l'altitude de chaque point du trace, pour le GPX", async () => {
  const chargeur = async (x, y, zoom) => {
    const tuile = new Float32Array(256 * 256);
    for (let i = 0; i < tuile.length; i++) {
      const [wx, wy] = [x * 256 + (i % 256) + 0.5, y * 256 + Math.floor(i / 256) + 0.5];
      tuile[i] = 50 + (wy % 256) / 10 + wx * 0;
    }
    return tuile;
  };
  const points = [[48.36, -4.57], [48.362, -4.57], [48.364, -4.569]];
  const mesure = await profil(points, { chargeur });
  assert.equal(mesure.altitudesPoints.length, points.length);
  for (const a of mesure.altitudesPoints) assert.ok(a > 49 && a < 77, `altitude ${a}`);
  // Un dixieme de metre, pas davantage : c'est ce qu'ecrit le GPX.
  for (const a of mesure.altitudesPoints) assert.equal(Math.round(a * 10) / 10, a);
  assert.ok(pixelMonde(48.36, -4.57)[0] > 0);
});
