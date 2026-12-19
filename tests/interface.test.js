// Chargement reel de l'interface, avec un DOM et un Leaflet reduits au
// strict necessaire. Sans cela, une erreur de cablage (element absent,
// variable lue avant sa declaration, ecouteur pose sur le mauvais objet) ne
// se verrait qu'en ouvrant la page dans un navigateur.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const RACINE = join(dirname(fileURLToPath(import.meta.url)), "..");

// Le chronometre du calcul ne doit pas retenir le processus de test une fois
// les tests finis.
const vraiSetInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => {
  const minuteur = vraiSetInterval(...args);
  minuteur.unref?.();
  return minuteur;
};
const html = readFileSync(join(RACINE, "docs", "index.html"), "utf-8");

// --- DOM minimal ----------------------------------------------------------
function faitElement(id = "") {
  const ecouteurs = new Map();
  return {
    id, textContent: "", innerHTML: "", value: "", checked: false,
    hidden: false, disabled: false, style: {}, href: "", download: "",
    firstElementChild: { style: {} },
    classList: {
      valeurs: new Set(),
      toggle(nom, actif) { actif ? this.valeurs.add(nom) : this.valeurs.delete(nom); },
      add(nom) { this.valeurs.add(nom); },
      remove(nom) { this.valeurs.delete(nom); },
      contains(nom) { return this.valeurs.has(nom); },
    },
    ecouteurs,
    addEventListener(type, fn) {
      if (!ecouteurs.has(type)) ecouteurs.set(type, []);
      ecouteurs.get(type).push(fn);
    },
    declenche(type, evenement = {}) {
      for (const fn of (ecouteurs.get(type) || [])) fn(evenement);
    },
    attributs: new Map(),
    setAttribute(nom, valeur) { this.attributs.set(nom, String(valeur)); },
    getAttribute(nom) { return this.attributs.get(nom) ?? null; },
    removeAttribute(nom) { this.attributs.delete(nom); },
    appendChild() {}, remove() {}, click() {},
    focus() { globalThis.focusSur = id; },
    scrollIntoView() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    offsetHeight: 0, offsetWidth: 0,
  };
}

function installeDOM() {
  // Tous les identifiants reellement presents dans la page : si app.js en
  // demande un qui n'y est pas, on le saura ici et pas en production.
  const declares = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  const elements = new Map(declares.map((id) => [id, faitElement(id)]));
  const reclames = new Set();

  // Etat initial tel que la page le declare : valeur des champs, option
  // choisie des listes, elements caches au depart.
  for (const [, balise, avant, id, apres] of
       html.matchAll(/<(\w+)\b([^>]*?)\sid="([^"]+)"([^>]*)>/g)) {
    const attributs = ` ${avant} ${apres} `;
    const element = elements.get(id);
    element.hidden = /\shidden[\s=]/.test(attributs);
    element.checked = /\schecked[\s=]/.test(attributs);
    const valeur = /\svalue="([^"]*)"/.exec(attributs);
    if (valeur) element.value = valeur[1];
    if (balise === "select") {
      const debut = html.indexOf(">", html.indexOf(`id="${id}"`));
      const options = html.slice(debut, html.indexOf("</select>", debut));
      const toutes = [...options.matchAll(/<option\b([^>]*)>/g)].map((o) => o[1]);
      const choisie = toutes.find((o) => /\sselected\b/.test(` ${o}`)) || toutes[0];
      element.value = /value="([^"]*)"/.exec(choisie)[1];
    }
  }

  globalThis.document = {
    getElementById(id) {
      reclames.add(id);
      return elements.get(id) || null;
    },
    createElement: () => faitElement(),
    documentElement: faitElement(),
    body: { appendChild() {} },
  };
  globalThis.localStorage = {
    valeurs: new Map(),
    getItem(cle) { return this.valeurs.get(cle) ?? null; },
    setItem(cle, valeur) { this.valeurs.set(cle, valeur); },
    removeItem(cle) { this.valeurs.delete(cle); },
  };
  // navigator existe deja dans Node et n'est pas remplacable : on y greffe
  // seulement ce que la page utilise.
  if (!globalThis.navigator.geolocation) {
    Object.defineProperty(globalThis.navigator, "geolocation", {
      value: { getCurrentPosition() {} }, configurable: true,
    });
  }
  globalThis.URL.createObjectURL = () => "blob:faux";
  globalThis.URL.revokeObjectURL = () => {};
  globalThis.Blob = class { constructor(parties) { this.parties = parties; } };

  const messages = [];
  globalThis.Worker = class {
    constructor(url, options) {
      this.url = String(url); this.options = options;
      globalThis.dernierTravailleur = this;
    }
    postMessage(m) { messages.push(m); }
    terminate() { this.termine = true; }
  };
  globalThis.messagesWorker = messages;

  const couche = () => ({ addTo() { return this; }, getBounds: () => "bornes",
                          setStyle() {}, setLatLng() { return this; }, setRadius() {} });
  globalThis.L = {
    map: (conteneur) => (globalThis.conteneurCarte = conteneur, {
      _ecouteurs: {},
      on(type, fn) { this._ecouteurs[type] = fn; },
      setView() { return this; }, getZoom: () => 16, fitBounds() {},
      zoomIn() { globalThis.zoomFait = (globalThis.zoomFait || 0) + 1; },
      zoomOut() { globalThis.zoomFait = (globalThis.zoomFait || 0) - 1; },
      removeLayer() {}, addLayer() {}, panBy() {}, invalidateSize() {},
    }),
    tileLayer: () => couche(),
    control: { layers: () => couche(), scale: () => couche() },
    marker: () => ({ addTo() { return this; }, on() {}, setLatLng() {},
                     getLatLng: () => ({ lat: 47.0, lng: 5.0 }) }),
    divIcon: (o) => o,
    latLng: (lat, lng) => ({ lat, lng }),
    polyline: () => couche(),
    circleMarker: () => couche(),
    circle: () => couche(),
  };

  return { elements, reclames };
}

test("l'interface se charge sans erreur, y compris avec des reglages memorises", async () => {
  const { elements, reclames } = installeDOM();
  // Cas le plus fragile : un visiteur qui revient, avec un depart memorise.
  globalThis.localStorage.setItem("generateur-boucle:reglages", JSON.stringify({
    lat: 47.0096, lon: 5.0096, zoom: 16, km: "9", niveau: "tolerant",
    arriveeActive: false,
  }));

  await import(`../docs/js/app.js?t=${Date.now()}`);

  // Chaque identifiant demande par le script existe bien dans la page.
  for (const id of reclames) {
    assert.ok(elements.has(id), `app.js demande #${id}, absent de index.html`);
  }
  // Les reglages memorises ont bien ete appliques.
  assert.equal(elements.get("km").value, "9");
  assert.equal(elements.get("niveau").value, "tolerant");
  assert.ok(reclames.has("btn-generer"));
  // Leaflet resout lui-meme l'identifiant du conteneur : on verifie qu'il
  // recoit bien celui qui existe dans la page.
  assert.equal(globalThis.conteneurCarte, "carte");
  assert.ok(elements.has("carte"), "le conteneur de carte doit exister");
});

test("le worker est bien un module, charge depuis le depot", async () => {
  installeDOM();
  await import(`../docs/js/app.js?t=${Date.now()}`);
  // app.js cree le worker au chargement du module.
  assert.ok(globalThis.messagesWorker, "le worker doit etre instancie");
});

test("effacer les reglages vide le stockage et demande le vidage du cache", async () => {
  const { elements } = installeDOM();
  globalThis.localStorage.setItem("generateur-boucle:reglages", '{"km":"12"}');
  await import(`../docs/js/app.js?t=${Date.now()}`);

  const bouton = elements.get("btn-oublier");
  assert.ok(typeof bouton.onclick === "function", "le bouton doit etre cable");
  bouton.onclick({ preventDefault() {} });

  assert.equal(globalThis.localStorage.getItem("generateur-boucle:reglages"), null);
  assert.ok(globalThis.messagesWorker.some((m) => m.type === "vide-cache"),
    "le cache des donnees OSM doit etre vide lui aussi");
});

test("generer sans depart pose refuse poliment au lieu de planter", async () => {
  const { elements } = installeDOM();
  await import(`../docs/js/app.js?t=${Date.now()}`);
  const bouton = elements.get("btn-generer");
  bouton.onclick();
  assert.ok(/Pose d'abord ton départ/.test(elements.get("message").innerHTML));
  assert.ok(!globalThis.messagesWorker.some((m) => m.type === "generer"),
    "aucun calcul ne doit partir sans point de depart");
});

test("la recherche d'adresse part sur Entree, pas sur la frappe", async () => {
  const { elements } = installeDOM();
  await import(`../docs/js/app.js?t=${Date.now()}`);
  const champ = elements.get("q");
  champ.value = "brest";

  // Frappe : rien ne doit partir.
  champ.declenche("input", {});
  assert.equal(champ.ecouteurs.has("input"), false,
    "aucun ecouteur de frappe ne doit exister sur le champ de recherche");

  // Entree : la recherche demarre (l'appel reseau echouera ici, c'est normal).
  let empeche = false;
  champ.declenche("keydown", { key: "Enter", preventDefault() { empeche = true; } });
  assert.ok(empeche, "la touche Entree doit etre interceptee");
});

test("les boutons de zoom sont cables sur la carte", async () => {
  const { elements } = installeDOM();
  globalThis.zoomFait = 0;
  await import(`../docs/js/app.js?t=${Date.now()}`);
  for (const id of ["zoom-plus", "zoom-moins", "recentrer"]) {
    assert.ok(typeof elements.get(id).onclick === "function", `#${id} non cable`);
  }
  elements.get("zoom-plus").onclick();
  elements.get("zoom-plus").onclick();
  elements.get("zoom-moins").onclick();
  assert.equal(globalThis.zoomFait, 1, "les clics doivent atteindre la carte");
  // Recentrer sans parcours ni depart ne doit pas planter.
  elements.get("recentrer").onclick();
});

test("la poignee replie et deplie le panneau", async () => {
  const { elements } = installeDOM();
  await import(`../docs/js/app.js?t=${Date.now()}`);
  const panneau = elements.get("panneau");
  const poignee = elements.get("poignee");
  assert.ok(typeof poignee.onclick === "function", "la poignee doit etre cablee");

  poignee.onclick();
  assert.ok(panneau.classList.contains("replie"));
  assert.equal(poignee.getAttribute("aria-expanded"), "false");
  poignee.onclick();
  assert.ok(!panneau.classList.contains("replie"));
  assert.equal(poignee.getAttribute("aria-expanded"), "true");
});

// --- parcours complet, worker simule ---------------------------------------
const DEPART_MEMORISE = JSON.stringify({ lat: 47.0096, lon: 5.0096, zoom: 16 });

/** Resultat tel que le worker l'envoie, pour une boucle de 7 km. */
function resultatType(modifs = {}) {
  const points = [];
  for (let i = 0; i <= 60; i++) {
    const a = (i / 60) * 2 * Math.PI;
    points.push([47.0096 + 0.01 * Math.sin(a), 5.0096 + 0.014 * (1 - Math.cos(a))]);
  }
  return {
    points, distance: 7040, cible: 7000, repetee: 0, accroche: 12,
    deplaceDepart: 0, deplaceArrivee: 0, longueurBoucle: 7040, tours: 1,
    doublement: 0, portionsDoublees: 0, bouclettes: 0, nbBouclettes: 0,
    types: [["footway", 3000], ["residential", 4040]],
    qualites: [["revêtement dur", 7040]], boucle: true, variante: 0,
    variantesEpuisees: false, relief: null, profil: null, nom: "Boucle 7.0 km du 19/12/2026",
    ...modifs,
  };
}

test("une distance mal saisie est refusee, et aucun calcul ne part", async () => {
  const { elements } = installeDOM();
  globalThis.localStorage.setItem("generateur-boucle:reglages", DEPART_MEMORISE);
  await import(`../docs/js/app.js?t=${Date.now()}`);
  elements.get("km").value = "sept";
  elements.get("btn-generer").onclick();
  assert.match(elements.get("message").innerHTML, /Distance/);
  assert.equal(elements.get("erreur-km").hidden, false);
  assert.equal(elements.get("km").getAttribute("aria-invalid"), "true");
  assert.ok(!globalThis.messagesWorker.some((m) => m.type === "generer"));
});

test("generer envoie les reglages au worker, distance a la francaise comprise", async () => {
  const { elements } = installeDOM();
  globalThis.localStorage.setItem("generateur-boucle:reglages", DEPART_MEMORISE);
  await import(`../docs/js/app.js?t=${Date.now()}`);
  elements.get("km").value = "4,5";
  elements.get("relief").value = "cible";
  elements.get("dplus").value = "120";
  elements.get("btn-generer").onclick();
  const envoi = globalThis.messagesWorker.find((m) => m.type === "generer");
  assert.ok(envoi, "le calcul doit partir");
  assert.equal(envoi.parametres.km, 4.5);
  assert.deepEqual(envoi.parametres.relief, { mode: "cible", cible: 120 });
  assert.equal(envoi.parametres.variante, 0);
  // Pendant le calcul, le bouton reste focalisable mais se dit inactif.
  assert.equal(elements.get("btn-generer").getAttribute("aria-disabled"), "true");
  assert.equal(elements.get("btn-generer").disabled, false);
  assert.equal(elements.get("btn-annuler").hidden, false);
});

test("le resultat s'affiche, et « autre boucle » redemande la suivante", async () => {
  const { elements } = installeDOM();
  globalThis.localStorage.setItem("generateur-boucle:reglages", DEPART_MEMORISE);
  await import(`../docs/js/app.js?t=${Date.now()}`);
  elements.get("btn-generer").onclick();
  const travailleur = globalThis.dernierTravailleur;
  travailleur.onmessage({ data: { type: "journal", ligne: "1/5 Reseau OpenStreetMap" } });
  assert.match(elements.get("statut").textContent, /Téléchargement/);
  travailleur.onmessage({ data: { type: "fini", resultat: resultatType() } });

  const bilan = elements.get("bilan");
  assert.equal(bilan.hidden, false);
  assert.match(bilan.innerHTML, /Ta boucle de 7,04 km/);
  assert.match(bilan.innerHTML, /data-action="gpx"/);
  assert.match(bilan.innerHTML, /Vérifie le tracé/);
  assert.match(bilan.innerHTML, /chemin piéton ou trottoir/, "types de voie en francais");
  assert.equal(globalThis.focusSur, "bilan", "le focus va au resultat");
  assert.equal(elements.get("btn-annuler").hidden, true);

  // Clic sur « Autre boucle », par delegation depuis le bilan.
  const bouton = { getAttribute: () => "autre" };
  bilan.declenche("click", { target: { closest: () => bouton } });
  const demandes = globalThis.messagesWorker.filter((m) => m.type === "generer");
  assert.equal(demandes.length, 2);
  assert.equal(demandes[1].parametres.variante, 1);
});

test("une erreur du moteur s'affiche a la place du resultat", async () => {
  const { elements } = installeDOM();
  globalThis.localStorage.setItem("generateur-boucle:reglages", DEPART_MEMORISE);
  await import(`../docs/js/app.js?t=${Date.now()}`);
  elements.get("btn-generer").onclick();
  globalThis.dernierTravailleur.onmessage({ data: { type: "erreur",
    message: "Trop peu de voies praticables <b>ici</b>." } });
  const message = elements.get("message").innerHTML;
  assert.match(message, /Trop peu de voies praticables/);
  assert.ok(!message.includes("<b>"), "le message est echappe");
  assert.equal(elements.get("bilan").hidden, true);
});

test("annuler arrete le calcul et repart d'un moteur neuf", async () => {
  const { elements } = installeDOM();
  globalThis.localStorage.setItem("generateur-boucle:reglages", DEPART_MEMORISE);
  await import(`../docs/js/app.js?t=${Date.now()}`);
  elements.get("btn-generer").onclick();
  const ancien = globalThis.dernierTravailleur;
  elements.get("btn-annuler").onclick();
  assert.equal(ancien.termine, true);
  assert.notEqual(globalThis.dernierTravailleur, ancien);
  assert.match(elements.get("statut").textContent, /annulé/);
  assert.equal(elements.get("btn-generer").getAttribute("aria-disabled"), "false");
});

test("un lien partage relance le meme calcul, et s'efface de la barre d'adresse", async () => {
  const { elements } = installeDOM();
  const remplacees = [];
  globalThis.location = { hash: "#d=48.35840,-4.56960&km=8&r=max&v=2",
                          pathname: "/genere-boucle/", search: "", origin: "https://exemple" };
  globalThis.history = { replaceState: (etat, titre, url) => remplacees.push(url) };
  try {
    await import(`../docs/js/app.js?t=${Date.now()}`);
  } finally {
    delete globalThis.location;
    delete globalThis.history;
  }
  const envoi = globalThis.messagesWorker.find((m) => m.type === "generer");
  assert.ok(envoi, "le lien doit lancer le calcul");
  assert.equal(envoi.parametres.lat, 48.3584);
  assert.equal(envoi.parametres.km, 8);
  assert.deepEqual(envoi.parametres.relief, { mode: "max" });
  assert.equal(envoi.parametres.variante, 2);
  assert.deepEqual(remplacees, ["/genere-boucle/"], "le fragment, qui contient le depart, est efface");
  assert.equal(elements.get("relief").value, "max");
  // Les reglages du lien ne remplacent pas ceux du visiteur.
  assert.equal(globalThis.localStorage.getItem("generateur-boucle:reglages"), null);
});
