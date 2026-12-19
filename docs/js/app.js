// Interface. Le calcul est delegue au worker : la carte reste manipulable
// pendant la generation.

import { chercheAdresse } from "./overpass.js";
import { profil, classePente } from "./altitude.js";
import { svgProfil, legendePentes, indiceEn, positionDe } from "./graphique.js";
import { ecritGPX, ecritGeoJSON } from "./sortie.js";
import { distanceHaversine } from "./geo.js";
import { lisDistance, lisDenivele, formatKm, libelleType, fragmentLien,
         litFragment } from "./saisie.js";

const $ = (id) => document.getElementById(id);
// Hors navigateur (tests), ni fenetre ni adresse : tout ce qui s'en sert
// passe par ces deux noms, et s'en passe.
const fenetre = typeof window !== "undefined" ? window : null;
const adresse = typeof location !== "undefined" ? location : null;

const bouton = $("btn-generer");
const journal = $("journal");
const detailsJournal = $("details-journal");
const barre = $("barre");
const statut = $("statut");
const boutonAnnuler = $("btn-annuler");
const bilan = $("bilan");
const message = $("message");
const resume = $("resume");
const champKm = $("km");
const curseur = $("curseur");
const erreurKm = $("erreur-km");
const champNiveau = $("niveau");
const aideNiveau = $("aide-niveau");
const champRelief = $("relief");
const blocDplus = $("bloc-dplus");
const champDplus = $("dplus");
const erreurDplus = $("erreur-dplus");
const aideRelief = $("aide-relief");
const precision = $("precision");

// --- etat ------------------------------------------------------------------
// Tout est declare ici, avant le premier appel : plusieurs fonctions servent
// des le chargement, pour remettre en place un depart memorise.
let marqueur = null, marqueurArrivee = null, trace = null;
let reperes = [];                // fleches de sens et bornes kilometriques
let aPoser = "depart";           // "depart", "arrivee", ou null : la carte ne pose rien
let nomDepart = null, nomArrivee = null;
let enCours = false;
let resultat = null;             // parcours affiche
let parametresCourants = null;   // reglages du calcul en cours
let parametresAffiches = null;   // reglages du parcours affiche
let releve = null;               // profil du parcours affiche : { pour, mesure }
let positionSuivie = null;
let debut = 0, minuteur = null, progression = 0, essais = 0;
let jetonRelief = 0;             // invalide un profil arrive trop tard
let curseurCarte = null;         // point du profil survole, montre sur la carte

const echappe = (texte) => String(texte).replace(/[&<>"]/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const kmCourt = (km) => `${String(km).replace(".", ",")} km`;

// Le dernier depart, la derniere distance et les dernieres preferences sont
// retenus par le navigateur, sur ce poste uniquement. Ce sont des reglages
// que l'utilisateur a lui-meme choisis : rien n'est transmis, rien n'est trace.
const MEMOIRE = "generateur-boucle:reglages";
function litMemoire() {
  try { return JSON.parse(localStorage.getItem(MEMOIRE) || "null") || {}; }
  catch (e) { return {}; }
}
function ecritMemoire(modifs) {
  try {
    localStorage.setItem(MEMOIRE, JSON.stringify(Object.assign(litMemoire(), modifs)));
  } catch (e) { /* navigation privee : on s'en passe */ }
}
const memoire = litMemoire();
const departConnu = typeof memoire.lat === "number" && typeof memoire.lon === "number";

// --- fonds de carte -------------------------------------------------------
// Uniquement des fonds OpenStreetMap : la couche satellite d'un fournisseur
// commercial a ete retiree faute de licence pour une diffusion publique.
const communs = { keepBuffer: 1, updateWhenZooming: false, maxZoom: 21 };
const fonds = {
  "Plan": L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    Object.assign({ maxNativeZoom: 19,
      attribution: '&copy; les contributeurs <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }, communs)),
  "Plan détaillé (plus lent)": L.tileLayer(
    "https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png",
    Object.assign({ maxNativeZoom: 20, subdomains: "abc",
      attribution: '&copy; OpenStreetMap France' }, communs)),
  "Relief": L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    Object.assign({ maxNativeZoom: 17, subdomains: "abc",
      attribution: '&copy; OpenTopoMap (CC-BY-SA), &copy; OpenStreetMap' }, communs)),
};

const carte = L.map("carte", {
  center: departConnu ? [memoire.lat, memoire.lon] : [46.7, 2.4],
  zoom: departConnu ? (memoire.zoom || 16) : 5,
  layers: [fonds["Plan"]],
  preferCanvas: true,
  zoomControl: false,          // remplace par #outils-carte, visibles au pouce
  tap: false,                  // evite le double declenchement sur iOS
});
const choixFond = L.control.layers(fonds, {}, { position: "topright" }).addTo(carte);
L.control.scale({ imperial: false, position: "bottomleft" }).addTo(carte);
// Leaflet nomme ce bouton en anglais, et seulement au survol.
if (choixFond.getContainer) {
  const ouvre = choixFond.getContainer().querySelector(".leaflet-control-layers-toggle");
  if (ouvre) {
    ouvre.title = "Fond de carte";
    ouvre.setAttribute("aria-label", "Changer de fond de carte");
  }
}

// --- feuille basse sur mobile --------------------------------------------
// Sur telephone le panneau devient une feuille que l'on replie : sinon il
// mange l'ecran et la carte, qui est l'essentiel, n'a plus de place.
const panneau = $("panneau");
const poignee = $("poignee");
const estMobile = () => !!(fenetre && typeof fenetre.matchMedia === "function"
  && fenetre.matchMedia("(max-width: 720px)").matches);

/** Hauteur de carte couverte par la feuille basse, 0 hors telephone. */
function hauteurFeuille() {
  if (!estMobile()) return 0;
  return Math.min(panneau.offsetHeight || 0, (fenetre.innerHeight || 0) * 0.7);
}

// Le panneau recouvre une partie de la carte : sans marge, un cadrage centre
// place une partie du parcours derriere lui.
function margeCarte() {
  if (document.body && document.body.classList
      && document.body.classList.contains("impression")) {
    return { padding: [16, 16] };
  }
  if (estMobile()) {
    return { paddingTopLeft: [24, 70], paddingBottomRight: [64, hauteurFeuille() + 24] };
  }
  const largeur = panneau.offsetWidth || 0;
  return largeur
    ? { paddingTopLeft: [largeur + 36, 30], paddingBottomRight: [74, 30] }
    : { padding: [40, 40] };
}

/** Centre la carte sur un point, dans la partie que le panneau laisse voir. */
function centreSur(latlng, zoom) {
  carte.setView(latlng, zoom, { animate: false });
  if (typeof carte.panBy !== "function") return;
  if (estMobile()) {
    const h = panneau.classList.contains("replie") ? 0 : hauteurFeuille();
    if (h) carte.panBy([0, Math.round(h / 2)], { animate: false });
  } else if (panneau.offsetWidth) {
    carte.panBy([-Math.round((panneau.offsetWidth + 12) / 2), 0], { animate: false });
  }
}

// L'attribution et l'echelle se calent au-dessus de la feuille, quelle que
// soit sa hauteur du moment.
function majHauteurFeuille() {
  const racine = document.documentElement;
  if (!racine || !racine.style || typeof racine.style.setProperty !== "function") return;
  racine.style.setProperty("--feuille",
    `${estMobile() ? Math.round(panneau.offsetHeight || 0) : 0}px`);
}

// Un resultat arrive feuille repliee : a la premiere ouverture, c'est lui
// qu'on montre, pas les reglages laisses a l'ecran avant le calcul.
let bilanAVoir = false;

function replie(actif) {
  panneau.classList.toggle("replie", actif);
  poignee.setAttribute("aria-expanded", actif ? "false" : "true");
  majHauteurFeuille();
  if (!actif && bilanAVoir && !bilan.hidden) {
    bilanAVoir = false;
    if (typeof bilan.scrollIntoView === "function") bilan.scrollIntoView({ block: "start" });
  }
}
poignee.onclick = () => replie(!panneau.classList.contains("replie"));
if (fenetre) fenetre.addEventListener("resize", majHauteurFeuille);

// --- outils de carte ------------------------------------------------------
$("zoom-plus").onclick = () => carte.zoomIn();
$("zoom-moins").onclick = () => carte.zoomOut();
$("recentrer").onclick = () => {
  if (trace) return carte.fitBounds(trace.getBounds(), margeCarte());
  if (marqueur) return centreSur(marqueur.getLatLng(), Math.max(carte.getZoom(), 16));
  if (positionSuivie) return centreSur(positionSuivie, Math.max(carte.getZoom(), 16));
};

// Suivre sa position : pour se reperer sur le parcours en courant, la page
// ouverte sur le telephone. Rien ne quitte le navigateur.
const boutonSuivre = $("suivre");
let suivi = null, pointPosition = null, cerclePosition = null;
function arreteSuivi() {
  if (suivi !== null && navigator.geolocation) navigator.geolocation.clearWatch(suivi);
  suivi = null;
  for (const couche of [pointPosition, cerclePosition]) if (couche) carte.removeLayer(couche);
  pointPosition = cerclePosition = null;
  boutonSuivre.setAttribute("aria-pressed", "false");
}
boutonSuivre.onclick = () => {
  if (suivi !== null) return arreteSuivi();
  if (!navigator.geolocation || !navigator.geolocation.watchPosition) {
    return afficheErreur("Ton navigateur ne donne pas accès à ta position.");
  }
  boutonSuivre.setAttribute("aria-pressed", "true");
  let premiere = true;
  suivi = navigator.geolocation.watchPosition((pos) => {
    const ll = L.latLng(pos.coords.latitude, pos.coords.longitude);
    const marge = Math.min(pos.coords.accuracy || 0, 500);
    positionSuivie = ll;
    if (!pointPosition) {
      cerclePosition = L.circle(ll, { radius: marge, color: "#1f6feb", weight: 1,
                                      fillOpacity: 0.12, interactive: false }).addTo(carte);
      pointPosition = L.circleMarker(ll, { radius: 7, color: "#ffffff", weight: 2,
                                           fillColor: "#1f6feb", fillOpacity: 1,
                                           interactive: false }).addTo(carte);
    } else {
      pointPosition.setLatLng(ll);
      cerclePosition.setLatLng(ll);
      cerclePosition.setRadius(marge);
    }
    if (premiere) { premiere = false; centreSur(ll, Math.max(carte.getZoom(), 16)); }
  }, (erreur) => {
    arreteSuivi();
    afficheErreur(erreur && erreur.code === 1
      ? "Accès à ta position refusé. Tu peux l'autoriser dans les réglages du navigateur."
      : "Position introuvable pour l'instant. Réessaie à découvert.");
  }, { enableHighAccuracy: true, maximumAge: 5000 });
};

// --- points de depart et d'arrivee ---------------------------------------
const jetonDepart = $("jeton-depart");
const jetonArrivee = $("jeton-arrivee");
const caseArrivee = $("case-arrivee");
const blocArrivee = $("bloc-arrivee");
const coordDepart = $("coord-depart");
const coordArrivee = $("coord-arrivee");

function icone(lettre, couleur) {
  return L.divIcon({
    className: "",
    html: `<div style="width:28px;height:28px;border-radius:50%;background:${couleur};`
        + `color:#fff;font:700 13px/24px system-ui,sans-serif;text-align:center;`
        + `border:2px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.45)">${lettre}</div>`,
    iconSize: [28, 28], iconAnchor: [14, 14],
  });
}

function majJetons() {
  jetonDepart.setAttribute("aria-pressed", aPoser === "depart" ? "true" : "false");
  jetonArrivee.setAttribute("aria-pressed", aPoser === "arrivee" ? "true" : "false");
}

const coordonnees = (ll) => `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;

function majCoord(enregistre) {
  const d = marqueur && marqueur.getLatLng();
  const a = marqueurArrivee && marqueurArrivee.getLatLng();
  coordDepart.textContent = d ? (nomDepart || `posé (${coordonnees(d)})`) : "pas encore posé";
  coordDepart.classList.toggle("pose", !!d);
  coordArrivee.textContent = a ? (nomArrivee || `posée (${coordonnees(a)})`) : "pas encore posée";
  coordArrivee.classList.toggle("pose", !!a);

  const manqueArrivee = caseArrivee.checked && !a;
  precision.textContent = !d
    ? "Pour poser le départ : touche la carte, cherche une adresse ou utilise ta position."
    : manqueArrivee ? "Touche maintenant la carte à l'endroit de l'arrivée."
    : aPoser === null ? "Pour déplacer un point, fais glisser son marqueur, ou touche « Départ » puis la carte."
    : (carte.getZoom() >= 15 ? ""
       : "Zoome sur le départ pour vérifier qu'il est bien sur une rue ou un chemin.");
  // Tant qu'il manque un point, le bouton parait en retrait mais reste
  // actif : une pression explique ce qui manque, plutot que de ne rien faire.
  // Il n'est vraiment inactif que pendant un calcul.
  bouton.classList.toggle("pas-pret", !d || manqueArrivee);
  bouton.setAttribute("aria-disabled", enCours ? "true" : "false");

  if (enregistre) {
    ecritMemoire({
      lat: d ? d.lat : null, lon: d ? d.lng : null, zoom: carte.getZoom(),
      arrivee: a ? { lat: a.lat, lon: a.lng } : null,
      arriveeActive: caseArrivee.checked,
    });
  }
}

/** Un point bouge alors qu'un parcours est affiche : il ne part plus de la. */
function signaleDeplacement() {
  if (!resultat || !trace) return;
  if (typeof trace.setStyle === "function") trace.setStyle({ opacity: 0.45, dashArray: "6 8" });
  resume.textContent = "point déplacé : à recalculer";
  statut.textContent = "Un point a bougé : touche « Générer le parcours » pour recalculer.";
}

function nouveauMarqueur(latlng, lettre, couleur, titre, quand) {
  const m = L.marker(latlng, { draggable: true, autoPan: true,
                               icon: icone(lettre, couleur), title: titre })
              .addTo(carte);
  m.on("dragstart", () => quand("debut"));
  m.on("drag", () => majCoord(false));
  m.on("dragend", () => { majCoord(true); signaleDeplacement(); });
  return m;
}

function poseDepart(latlng, { recentre = false, enregistre = true, nom = null } = {}) {
  nomDepart = nom;
  if (marqueur) marqueur.setLatLng(latlng);
  else {
    marqueur = nouveauMarqueur(latlng, "D", "#1f7a3d",
      "Départ (fais-le glisser pour le déplacer)", () => { nomDepart = null; });
  }
  if (recentre) centreSur(latlng, Math.max(carte.getZoom(), 16));
  majCoord(enregistre);
}

function poseArrivee(latlng, { recentre = false, enregistre = true, nom = null } = {}) {
  nomArrivee = nom;
  if (marqueurArrivee) marqueurArrivee.setLatLng(latlng);
  else {
    marqueurArrivee = nouveauMarqueur(latlng, "A", "#b42318",
      "Arrivée (fais-la glisser pour la déplacer)", () => { nomArrivee = null; });
  }
  if (recentre) centreSur(latlng, Math.max(carte.getZoom(), 16));
  majCoord(enregistre);
}

/** Pose le point attendu ; renvoie lequel. */
function pose(latlng, options = {}) {
  const quoi = aPoser === "arrivee" && caseArrivee.checked ? "arrivee" : "depart";
  if (quoi === "arrivee") poseArrivee(latlng, options);
  else poseDepart(latlng, options);
  // Une fois un parcours affiche, la carte ne deplace plus rien d'un simple
  // toucher : en l'explorant, on ne doit pas perdre son depart.
  aPoser = caseArrivee.checked && !marqueurArrivee ? "arrivee"
         : resultat ? null : aPoser === "arrivee" ? "arrivee" : "depart";
  majJetons();
  majCoord(false);
  signaleDeplacement();
  return quoi;
}

jetonDepart.onclick = () => {
  aPoser = aPoser === "depart" && resultat ? null : "depart";
  majJetons(); majCoord(false);
};
jetonArrivee.onclick = () => {
  aPoser = aPoser === "arrivee" && resultat ? null : "arrivee";
  majJetons(); majCoord(false);
};

caseArrivee.addEventListener("change", () => {
  blocArrivee.hidden = !caseArrivee.checked;
  if (!caseArrivee.checked) {
    if (marqueurArrivee) { carte.removeLayer(marqueurArrivee); marqueurArrivee = null; }
    nomArrivee = null;
    aPoser = resultat ? null : "depart";
  } else if (!marqueurArrivee) {
    aPoser = "arrivee";
  }
  majJetons();
  majCoord(true);
});

if (memoire.arriveeActive) { caseArrivee.checked = true; blocArrivee.hidden = false; }
if (departConnu) poseDepart(L.latLng(memoire.lat, memoire.lon), { enregistre: false });
if (caseArrivee.checked && memoire.arrivee) {
  poseArrivee(L.latLng(memoire.arrivee.lat, memoire.arrivee.lon), { enregistre: false });
}
aPoser = (caseArrivee.checked && !marqueurArrivee) ? "arrivee" : "depart";
majJetons();

carte.on("click", (e) => {
  if (enCours) return;
  if (!aPoser) {
    // Un parcours est affiche : on explique plutot que de deplacer.
    if (L.popup) {
      L.popup({ autoClose: true, closeButton: true, className: "bulle" })
        .setLatLng(e.latlng)
        .setContent("Pour déplacer le départ, fais glisser le marqueur <b>D</b>, "
                  + "ou touche « Départ » dans les réglages puis la carte.")
        .openOn(carte);
    }
    return;
  }
  // De si loin, un toucher ne vise aucune rue : on se rapproche d'abord.
  const zoom = carte.getZoom();
  if (zoom < 14) {
    carte.setView(e.latlng, zoom < 10 ? 13 : 16);
    precision.textContent = "Rapproché : touche à nouveau la carte pour poser le "
      + (aPoser === "arrivee" ? "point d'arrivée." : "départ.");
    return;
  }
  pose(e.latlng);
});
carte.on("zoomend", () => majCoord(false));

const infoRecherche = $("info-recherche");

$("btn-position").onclick = () => {
  if (!navigator.geolocation) {
    return afficheErreur("Ton navigateur ne donne pas accès à ta position : "
                       + "touche la carte ou cherche une adresse.");
  }
  infoRecherche.textContent = "Recherche de ta position…";
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const quoi = pose(L.latLng(pos.coords.latitude, pos.coords.longitude),
                        { recentre: true, nom: "ta position" });
      const marge = Math.round(pos.coords.accuracy || 0);
      infoRecherche.textContent = `${quoi === "arrivee" ? "Arrivée posée" : "Départ posé"} `
        + `à ta position${marge ? `, à ${marge} m près` : ""}.`;
    },
    (erreur) => {
      infoRecherche.textContent = "";
      afficheErreur(erreur && erreur.code === 1
        ? "Tu as refusé l'accès à ta position. Autorise-le dans les réglages du "
          + "navigateur, ou touche simplement la carte."
        : "Position introuvable pour l'instant. Réessaie, ou touche la carte.");
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
};

// --- recherche d'adresse --------------------------------------------------
// Sur validation uniquement : la politique d'usage de Nominatim interdit les
// recherches declenchees a chaque frappe.
const champQ = $("q");
const zoneResultats = $("resultats");

function choisitLieu(lieu) {
  const nom = String(lieu.display_name || "").split(",").slice(0, 2).join(",").trim();
  const quoi = pose(L.latLng(parseFloat(lieu.lat), parseFloat(lieu.lon)),
                    { recentre: true, nom });
  zoneResultats.innerHTML = "";
  champQ.value = "";
  infoRecherche.textContent = `${quoi === "arrivee" ? "Arrivée posée" : "Départ posé"} : `
    + `${nom}. Vérifie sur la carte, et fais glisser le marqueur si besoin.`;
  const jeton = quoi === "arrivee" ? jetonArrivee : jetonDepart;
  if (typeof jeton.focus === "function") jeton.focus();
}

async function lanceRecherche() {
  const q = champQ.value.trim();
  if (q.length < 3) {
    infoRecherche.textContent = "Tape au moins trois lettres : une ville, une rue, un lieu.";
    return;
  }
  zoneResultats.innerHTML = "";
  infoRecherche.textContent = "Recherche…";
  try {
    const lieux = (await chercheAdresse(q)).slice(0, 5);
    if (!lieux.length) {
      infoRecherche.textContent = "Aucune adresse trouvée. Ajoute le nom de la ville, "
                                + "ou touche directement la carte.";
      return;
    }
    infoRecherche.textContent = lieux.length === 1 ? "Une adresse trouvée :"
      : `${lieux.length} adresses trouvées, choisis la bonne :`;
    let premier = null;
    for (const lieu of lieux) {
      const ligne = document.createElement("li");
      const choix = document.createElement("button");
      choix.type = "button";
      choix.textContent = lieu.display_name;
      choix.onclick = () => choisitLieu(lieu);
      ligne.appendChild(choix);
      zoneResultats.appendChild(ligne);
      premier = premier || choix;
    }
    if (premier && typeof premier.focus === "function") premier.focus();
  } catch (e) {
    infoRecherche.textContent = "La recherche d'adresse ne répond pas pour l'instant. "
      + "Touche directement la carte, ou utilise ta position.";
  }
}

$("btn-chercher").onclick = lanceRecherche;
champQ.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); lanceRecherche(); }
});

// --- reglages -------------------------------------------------------------
function signaleChamp(champ, zone, texte) {
  zone.textContent = texte;
  zone.hidden = false;
  champ.setAttribute("aria-invalid", "true");
}
function effaceErreurChamp(champ, zone) {
  zone.textContent = "";
  zone.hidden = true;
  champ.setAttribute("aria-invalid", "false");
}

/** Distance saisie, en km, ou null (l'erreur s'affiche si demande). */
function distanceSaisie(montreErreur) {
  const lu = lisDistance(champKm.value);
  if (lu.erreur) {
    if (montreErreur) signaleChamp(champKm, erreurKm, lu.erreur);
    return null;
  }
  effaceErreurChamp(champKm, erreurKm);
  return lu.km;
}

/** Denivele demande : null sans contrainte, undefined si la saisie est fausse. */
function reliefDemande(montreErreur) {
  const mode = champRelief.value;
  if (mode === "cible") {
    const lu = lisDenivele(champDplus.value);
    if (lu.erreur) {
      if (montreErreur) signaleChamp(champDplus, erreurDplus, lu.erreur);
      return undefined;
    }
    effaceErreurChamp(champDplus, erreurDplus);
    return { mode, cible: lu.metres };
  }
  return mode === "plat" || mode === "max" ? { mode } : null;
}

const AIDES_NIVEAU = {
  strict: "Seulement des voies au revêtement dur ou stabilisé : pour courir en "
        + "chaussures de route, même après la pluie.",
  normal: "Rues, trottoirs et chemins que la carte décrit comme praticables. "
        + "Le bon choix dans la plupart des cas.",
  tolerant: "Ajoute les sentiers mal décrits et les routes sans trottoir : à "
          + "réserver aux coins que tu connais.",
};
const AIDES_RELIEF = {
  libre: "Le relief n'entre pas dans le choix. Le profil s'affiche quand même "
       + "avec le résultat.",
  plat: "Parmi les boucles de la bonne distance, celle qui monte le moins.",
  cible: "Repères : 5 m par km, c'est plat ; 15 m par km, c'est vallonné ; "
       + "30 m par km et plus, ça grimpe.",
  max: "Parmi les boucles de la bonne distance, celle qui monte le plus.",
};
const NOTE_RELIEF = " La distance passe avant le dénivelé, qui vient d'un modèle "
                  + "de terrain précis à quelques mètres près.";

function majAideNiveau() { aideNiveau.textContent = AIDES_NIVEAU[champNiveau.value] || ""; }
function majRelief() {
  const mode = champRelief.value;
  blocDplus.hidden = mode !== "cible";
  aideRelief.textContent = (AIDES_RELIEF[mode] || "") + (mode !== "libre" ? NOTE_RELIEF : "");
}

function appliqueReglages({ km, niveau, relief, dplus }) {
  if (km) {
    champKm.value = String(km).replace(".", ",");
    const lu = lisDistance(km);
    if (lu.km) curseur.value = String(Math.min(lu.km, 42));
  }
  if (niveau && AIDES_NIVEAU[niveau]) champNiveau.value = niveau;
  if (relief && AIDES_RELIEF[relief]) champRelief.value = relief;
  if (dplus !== undefined && dplus !== null) champDplus.value = String(dplus);
  majAideNiveau();
  majRelief();
}
appliqueReglages(memoire);

champKm.addEventListener("input", () => {
  const km = distanceSaisie(false);
  if (km !== null) {
    curseur.value = String(Math.min(km, 42));
    ecritMemoire({ km: String(km) });
  }
});
// L'erreur ne s'affiche qu'en quittant le champ : pas pendant qu'on tape.
champKm.addEventListener("change", () => distanceSaisie(true));
curseur.addEventListener("input", () => {
  champKm.value = String(curseur.value).replace(".", ",");
  effaceErreurChamp(champKm, erreurKm);
  ecritMemoire({ km: String(curseur.value) });
});
champNiveau.addEventListener("change", () => {
  majAideNiveau();
  ecritMemoire({ niveau: champNiveau.value });
});
champRelief.addEventListener("change", () => {
  // Premier choix d'un denivele precis : une valeur vallonnee pour la
  // distance demandee, plutot qu'un chiffre sans rapport avec elle.
  if (champRelief.value === "cible" && memoire.dplus === undefined) {
    const km = distanceSaisie(false);
    if (km) champDplus.value = String(Math.max(20, Math.round(km * 15 / 10) * 10));
  }
  majRelief();
  ecritMemoire({ relief: champRelief.value });
});
champDplus.addEventListener("input", () => {
  const lu = lisDenivele(champDplus.value);
  if (!lu.erreur) {
    effaceErreurChamp(champDplus, erreurDplus);
    memoire.dplus = lu.metres;
    ecritMemoire({ dplus: lu.metres });
  }
});
champDplus.addEventListener("change", () => reliefDemande(true));

$("btn-oublier").onclick = (e) => {
  if (e && e.preventDefault) e.preventDefault();
  try { localStorage.removeItem(MEMOIRE); } catch (err) { /* rien a faire */ }
  travailleur.postMessage({ type: "vide-cache" });
  // La page revient a son etat de premiere visite, sans rien reecrire.
  if (enCours) annule();
  effaceParcours();
  for (const m of [marqueur, marqueurArrivee]) if (m) carte.removeLayer(m);
  marqueur = marqueurArrivee = null;
  nomDepart = nomArrivee = null;
  caseArrivee.checked = false;
  blocArrivee.hidden = true;
  aPoser = "depart";
  delete memoire.dplus;
  champDplus.value = "150";
  appliqueReglages({ km: "7", niveau: "normal", relief: "libre" });
  effaceErreurChamp(champKm, erreurKm);
  effaceErreurChamp(champDplus, erreurDplus);
  majJetons();
  majCoord(false);
  message.innerHTML = '<p class="info-bloc">Réglages effacés de ce navigateur. '
                    + 'Effacement des données de carte gardées en cache…</p>';
};

// --- generation -----------------------------------------------------------
function afficheErreur(texte) {
  message.innerHTML = `<p class="erreur">${echappe(texte)}</p>`;
  statut.textContent = "";
  if (panneau.classList.contains("replie")) replie(false);
  if (typeof message.scrollIntoView === "function") message.scrollIntoView({ block: "nearest" });
}

function creeTravailleur() {
  const w = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  w.onmessage = ({ data }) => recoit(data);
  w.onerror = () => {
    finGeneration();
    afficheErreur("Le moteur de calcul n'a pas pu démarrer. Ton navigateur est "
                + "peut-être trop ancien : il faut un navigateur à jour.");
  };
  return w;
}
let travailleur = creeTravailleur();

function recoit(data) {
  if (data.type === "journal") return avance(data.ligne);
  if (data.type === "fini") {
    const duree = Math.max(1, Math.round((Date.now() - debut) / 1000));
    finGeneration();
    dessine(data.resultat);
    statut.textContent = `Parcours trouvé en ${duree} s.`;
    return;
  }
  if (data.type === "erreur") {
    finGeneration();
    resume.textContent = "";
    afficheErreur(data.message);
    return;
  }
  if (data.type === "cache-vide") {
    message.innerHTML = '<p class="info-bloc">Réglages et données de carte en cache '
                      + 'effacés de ce navigateur.</p>';
  }
}

// Le journal technique reste disponible, replie ; le statut dit la meme chose
// en clair, une etape a la fois.
function avance(ligne) {
  journal.textContent += (journal.textContent ? "\n" : "") + ligne;
  journal.scrollTop = journal.scrollHeight;
  const versArrivee = parametresCourants && parametresCourants.arrivee;
  let etape = null, part = null, m;
  if (/^1\/5/.test(ligne)) {
    etape = "Téléchargement des rues et chemins autour du départ…"; part = 0.04;
  } else if (/^ {2}zone etendue/.test(ligne)) {
    etape = "Grande zone : la première fois, le téléchargement peut prendre une "
          + "minute ou deux. Ensuite, elle reste en cache.";
  } else if (/^2\/5/.test(ligne)) {
    etape = "Tri des voies praticables…"; part = 0.2;
  } else if (/^3\/5/.test(ligne)) {
    etape = "Suppression des impasses…"; part = 0.25;
  } else if (/^4\/5/.test(ligne)) {
    etape = versArrivee ? "Recherche du meilleur parcours…" : "Recherche de la meilleure boucle…";
    part = 0.3; essais = 0;
  } else if (/^ {2}seconde recherche/.test(ligne)) {
    etape = "Seconde recherche, pour approcher le dénivelé demandé…"; essais = 0;
  } else if ((m = /^ {2}essai d'un parcours de ([\d.]+) ?km a faire (\d+) fois/.exec(ligne))) {
    etape = `Pas de boucle unique à cette distance : essai d'une boucle de `
          + `${kmCourt(Number(m[1]))} à faire ${m[2]} fois…`;
    essais = 0;
  } else if (/^ {2}cap /.test(ligne) || /point\(s\) de passage/.test(ligne)) {
    essais++;
    part = 0.3 + 0.62 * Math.min(1, essais / (versArrivee ? 6 : 16));
  } else if (/^5\/5/.test(ligne)) {
    etape = "Dernières vérifications du tracé…"; part = 0.96;
  }
  if (etape) statut.textContent = etape;
  if (part !== null) {
    progression = Math.max(progression, part);
    barre.firstElementChild.style.width = `${Math.round(progression * 100)}%`;
  }
}

function parametresSaisis() {
  if (!marqueur) {
    afficheErreur("Pose d'abord ton départ : touche la carte, cherche une adresse "
                + "ou utilise ta position.");
    return null;
  }
  const arrivee = caseArrivee.checked && marqueurArrivee ? marqueurArrivee.getLatLng() : null;
  if (caseArrivee.checked && !arrivee) {
    afficheErreur("Pose l'arrivée : touche « Arrivée » puis la carte, ou décoche "
                + "« Arrivée différente du départ ».");
    return null;
  }
  const km = distanceSaisie(true);
  if (km === null) {
    afficheErreur(`Distance : ${erreurKm.textContent}`);
    if (typeof champKm.focus === "function") champKm.focus();
    return null;
  }
  const relief = reliefDemande(true);
  if (relief === undefined) {
    afficheErreur(`Dénivelé : ${erreurDplus.textContent}`);
    if (typeof champDplus.focus === "function") champDplus.focus();
    return null;
  }
  const d = marqueur.getLatLng();
  return {
    lat: d.lat, lon: d.lng, km,
    arrivee: arrivee ? [arrivee.lat, arrivee.lng] : null,
    niveau: champNiveau.value, relief, variante: 0,
  };
}

bouton.onclick = () => {
  if (enCours) return;
  const p = parametresSaisis();
  if (p) lance(p);
};

function lance(p) {
  parametresCourants = p;
  enCours = true;
  bouton.setAttribute("aria-disabled", "true");
  bouton.textContent = "Calcul en cours…";
  message.innerHTML = "";
  journal.textContent = "";
  detailsJournal.hidden = false;
  progression = 0; essais = 0;
  barre.firstElementChild.style.width = "0";
  barre.hidden = false;
  boutonAnnuler.hidden = false;
  statut.textContent = "Préparation du calcul…";
  effaceParcours();
  resume.textContent = "calcul en cours…";

  debut = Date.now();
  minuteur = setInterval(() => {
    const s = Math.round((Date.now() - debut) / 1000);
    bouton.textContent = `Calcul en cours… ${s} s`;
    resume.textContent = `calcul en cours… ${s} s`;
  }, 1000);

  travailleur.postMessage({
    type: "generer",
    parametres: {
      lat: p.lat, lon: p.lon, km: p.km, arrivee: p.arrivee,
      niveau: p.niveau, relief: p.relief, variante: p.variante || 0,
    },
  });
}

function finGeneration() {
  enCours = false;
  clearInterval(minuteur);
  bouton.textContent = "Générer le parcours";
  boutonAnnuler.hidden = true;
  barre.hidden = true;
  majCoord(false);
}

function annule() {
  if (!enCours) return;
  travailleur.terminate();
  travailleur = creeTravailleur();
  finGeneration();
  resume.textContent = "";
  statut.textContent = "Calcul annulé.";
}
boutonAnnuler.onclick = () => {
  annule();
  if (typeof bouton.focus === "function") bouton.focus();
};

function effaceReperes() {
  for (const m of reperes) carte.removeLayer(m);
  reperes = [];
}

function effaceParcours() {
  if (trace) { carte.removeLayer(trace); trace = null; }
  effaceReperes();
  if (curseurCarte) { carte.removeLayer(curseurCarte); curseurCarte = null; }
  resultat = null;
  releve = null;
  jetonRelief++;
  bilan.hidden = true;
  bilan.innerHTML = "";
  if (!enCours) resume.textContent = "";
  if (aPoser === null) aPoser = "depart";
  majJetons();
}

function telecharge(contenu, nomFichier, type) {
  const url = URL.createObjectURL(new Blob([contenu], { type }));
  const lien = document.createElement("a");
  lien.href = url; lien.download = nomFichier;
  document.body.appendChild(lien); lien.click(); lien.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- lien partage -----------------------------------------------------------
// Les reglages arrivent dans le fragment de l'adresse (#...), qui ne quitte
// jamais le navigateur. On l'efface aussitot de la barre d'adresse : il
// contient un point de depart. Ces reglages ne remplacent pas ceux du
// visiteur tant qu'il ne les modifie pas lui-meme.
function ouvreLien() {
  const lien = adresse ? litFragment(adresse.hash) : null;
  if (!lien) return;
  try {
    if (typeof history !== "undefined") {
      history.replaceState(null, "", adresse.pathname + adresse.search);
    }
  } catch (e) { /* adresse laissee telle quelle */ }
  if (enCours) annule();
  effaceParcours();
  caseArrivee.checked = !!lien.arrivee;
  blocArrivee.hidden = !lien.arrivee;
  if (!lien.arrivee && marqueurArrivee) {
    carte.removeLayer(marqueurArrivee); marqueurArrivee = null;
  }
  poseDepart(L.latLng(lien.depart[0], lien.depart[1]), { enregistre: false });
  if (lien.arrivee) {
    poseArrivee(L.latLng(lien.arrivee[0], lien.arrivee[1]), { enregistre: false });
  }
  appliqueReglages({ km: String(lien.km), niveau: lien.niveau, relief: lien.relief.mode,
                     dplus: lien.relief.cible });
  centreSur(L.latLng(lien.depart[0], lien.depart[1]), 15);
  aPoser = "depart";
  majJetons();
  lance({
    lat: lien.depart[0], lon: lien.depart[1], km: lien.km, arrivee: lien.arrivee,
    niveau: lien.niveau, relief: lien.relief.mode === "libre" ? null : lien.relief,
    variante: lien.variante,
  });
  statut.textContent = "Parcours partagé : calcul avec les réglages du lien…";
}
if (fenetre) fenetre.addEventListener("hashchange", ouvreLien);

/** Adresse du site, sans fragment ni parametres. */
const adresseSite = () => (adresse ? adresse.origin + adresse.pathname : "");

// --- impression -------------------------------------------------------------
// La carte passe en tete de page, a la taille d'une demi-feuille : Leaflet doit
// le savoir pour charger les bonnes tuiles avant que la page parte.
let impressionPrete = false;
function prepareImpression() {
  if (impressionPrete || !document.body || !document.body.classList) return;
  impressionPrete = true;
  document.body.classList.add("impression");
  carte.invalidateSize({ animate: false });
  if (trace) carte.fitBounds(trace.getBounds(), margeCarte());
}
function finImpression() {
  if (!impressionPrete) return;
  impressionPrete = false;
  document.body.classList.remove("impression");
  carte.invalidateSize({ animate: false });
  if (trace) carte.fitBounds(trace.getBounds(), margeCarte());
}
if (fenetre) {
  fenetre.addEventListener("beforeprint", prepareImpression);
  fenetre.addEventListener("afterprint", finImpression);
}

// --- actions sur le parcours affiche -------------------------------------
bilan.addEventListener("click", (e) => {
  const cible = e.target && typeof e.target.closest === "function"
    ? e.target.closest("[data-action]") : null;
  if (!cible || !resultat) return;
  const action = cible.getAttribute("data-action");
  if (action === "gpx") telechargeGPX();
  else if (action === "geojson") telechargeGeoJSON();
  else if (action === "autre") autreProposition();
  else if (action === "partager") partage();
  else if (action === "imprimer") imprime();
});

/** Retour d'une action, visible meme feuille repliee. */
function retourAction(texte) {
  const zone = $("retour-action");
  if (zone) zone.textContent = texte;
}

function nomFichier(res) {
  const tours = res.tours || 1;
  return `${new Date().toISOString().slice(0, 10)}_`
    + (tours > 1 ? `${(res.distance / tours / 1000).toFixed(1)}km_x${tours}`
                 : `${(res.distance / 1000).toFixed(1)}km`)
    + ((res.variante || 0) > 0 ? `_proposition${res.variante + 1}` : "");
}

/** Montee totale de la sortie, en metres, si le relief a pu etre lu. */
function monteeTotale(res) {
  if (!releve || releve.pour !== res) return null;
  return Math.round(releve.mesure.montee * (res.tours || 1));
}

function descriptionTrace(res) {
  const tours = res.tours || 1;
  const montee = monteeTotale(res);
  return (tours > 1 ? `${formatKm(res.distance / tours)} à faire ${tours} fois`
                    : formatKm(res.distance))
    + (montee !== null ? `, ${montee} m de dénivelé positif` : "")
    + (res.repetee < 1 ? ", sans aller-retour" : "")
    + ". Tracé calculé à partir des données OpenStreetMap : vérifie-le avant de partir.";
}

function telechargeGPX() {
  const res = resultat;
  const altitudes = releve && releve.pour === res ? releve.mesure.altitudesPoints : null;
  telecharge(ecritGPX(res.points, res.nom, { altitudes, description: descriptionTrace(res) }),
             `${nomFichier(res)}.gpx`, "application/gpx+xml");
  retourAction(`Fichier ${nomFichier(res)}.gpx téléchargé`
    + (altitudes ? ", altitudes comprises." : "."));
}

function telechargeGeoJSON() {
  telecharge(ecritGeoJSON(resultat.points), `${nomFichier(resultat)}.geojson`,
             "application/geo+json");
  retourAction(`Fichier ${nomFichier(resultat)}.geojson téléchargé.`);
}

function autreProposition() {
  if (enCours || !parametresAffiches) return;
  const res = resultat;
  const suivante = res.variantesEpuisees ? 0 : (res.variante || 0) + 1;
  lance({ ...parametresAffiches, variante: suivante });
}

async function partage() {
  const p = parametresAffiches;
  if (!p) return;
  const lien = adresseSite() + fragmentLien({
    depart: [p.lat, p.lon], arrivee: p.arrivee, km: p.km, niveau: p.niveau,
    relief: p.relief, variante: resultat.variante || 0,
  });
  const avertissement = " Il contient ton point de départ : ne l'envoie qu'à qui tu veux.";
  if (navigator.share) {
    try {
      await navigator.share({ title: "Générateur de boucles",
                              text: `Une ${resultat.boucle ? "boucle" : "course"} de `
                                  + `${formatKm(resultat.distance)} à essayer`, url: lien });
      retourAction("Lien partagé." + avertissement);
      return;
    } catch (e) {
      if (e && e.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(lien);
    retourAction("Lien copié : colle-le dans un message." + avertissement);
  } catch (e) {
    retourAction(`Copie ce lien : ${lien}`);
  }
}

function imprime() {
  if (!fenetre || typeof fenetre.print !== "function") return;
  prepareImpression();
  // Le temps que les tuiles du nouveau cadrage arrivent.
  setTimeout(() => fenetre.print(), 1200);
}

// Ouverture d'un lien partage, une fois tout en place.
ouvreLien();

// --- affichage du resultat -------------------------------------------------
function dessine(r) {
  resultat = r;
  parametresAffiches = parametresCourants;
  const tours = r.tours || 1;
  const parTour = r.distance / tours;
  const quoi = r.boucle ? "boucle" : "parcours";
  const epuisee = !!r.variantesEpuisees;
  const rang = (r.variante || 0) + 1;

  trace = L.polyline(r.points, { color: "#e8590c", weight: 5, opacity: 0.92,
                                 interactive: false }).addTo(carte);
  poseReperes(r.points);
  replaceMarqueurs(r);
  aPoser = null;
  majJetons();
  majCoord(false);

  const propre = r.repetee < 1;
  const ecart = r.distance - r.cible;
  resumeResultat(r);

  const titre = tours > 1 ? `Une boucle de ${formatKm(parTour)} à faire ${tours} fois`
    : r.boucle ? `Ta boucle de ${formatKm(r.distance)}` : `Ton parcours de ${formatKm(r.distance)}`;
  const proposition = epuisee
    ? `Plus d'autre ${quoi} vraiment différente avec ces réglages : voici la dernière `
      + `(proposition ${rang}).`
    : rang > 1 ? `Proposition ${rang}, différente des précédentes.`
    : `Proposition 1, la meilleure trouvée. « Autre ${quoi} » en propose une différente.`;

  let html = `<h2 id="titre-bilan">${titre}</h2><p class="proposition">${proposition}</p>`;

  html += '<div class="actions">'
    + '<button type="button" class="principal" data-action="gpx">Télécharger le GPX</button>'
    + `<button type="button" class="secondaire" data-action="autre">`
    + `${epuisee ? "Revenir à la première" : `Autre ${quoi}`}</button>`
    + '<button type="button" class="secondaire" data-action="partager">Partager</button>'
    + '<div class="secondaires">'
    + '<button type="button" class="secondaire petit" data-action="imprimer">Imprimer</button>'
    + '<button type="button" class="secondaire petit" data-action="geojson">GeoJSON</button>'
    + '</div><p class="retour" id="retour-action" role="status" aria-live="polite"></p></div>';
  html += '<p class="aide aide-gpx">Le GPX s\'ouvre dans ta montre ou ton application '
        + `de course${tours > 1 ? " ; il contient un seul tour" : ""}.</p>`;

  if (tours > 1) {
    html += `<p class="avertissement">Aucune boucle unique ne tient ${formatKm(r.cible)} `
          + "sans aller-retour ni route dangereuse autour de ce départ. Le GPX contient "
          + `un seul tour de ${formatKm(parTour)} : fais-le ${tours} fois.</p>`;
  } else if (Math.abs(ecart) > r.cible * 0.05) {
    html += `<p class="alerte">${ecart < 0 ? "Plus court" : "Plus long"} que demandé : `
          + `${formatKm(r.distance)} pour ${formatKm(r.cible)}. Les rues et chemins `
          + "autour de ce départ ne permettent pas mieux avec ces réglages.</p>";
  }
  if (r.deplaceDepart > 0 || r.deplaceArrivee > 0) {
    const deplace = r.deplaceDepart > 0 && r.deplaceArrivee > 0
      ? "Les deux points ont été déplacés"
      : r.deplaceDepart > 0 ? `Le départ a été déplacé de ${Math.round(r.deplaceDepart)} m`
      : `L'arrivée a été déplacée de ${Math.round(r.deplaceArrivee)} m`;
    html += `<p class="avertissement">${deplace} : l'endroit posé n'est relié à aucune `
          + "rue praticable dans OpenStreetMap. Le marqueur a suivi, pour que la carte "
          + "montre le vrai départ.</p>";
  }

  html += "<table>";
  html += `<tr><th scope="row">Distance</th><td><b>${formatKm(r.distance)}</b> `
        + `<span class="doux">(${ecart >= 0 ? "+" : "−"}${Math.abs(Math.round(ecart))} m)</span></td></tr>`;
  html += `<tr><th scope="row">Dénivelé positif</th><td id="dplus-bilan">…</td></tr>`;
  html += `<tr><th scope="row">Aller-retour</th><td class="${propre ? "bon" : ""}">`
        + `${propre ? "aucun" : `${Math.round(r.repetee)} m`}</td></tr>`;
  html += `<tr><th scope="row">Rue longée deux fois</th><td class="${r.doublement > 0 ? "" : "bon"}">`
        + `${r.doublement > 0 ? `${Math.round(r.doublement)} m` : "jamais"}</td></tr>`;
  html += `<tr><th scope="row">Crochets</th><td class="${r.nbBouclettes > 0 ? "" : "bon"}">`
        + `${r.nbBouclettes > 0 ? `${r.nbBouclettes} (${Math.round(r.bouclettes)} m)` : "aucun"}`
        + "</td></tr>";
  html += `<tr><th scope="row">Départ</th><td>à ${Math.round(r.accroche)} m du point posé</td></tr>`;
  html += "</table>";

  html += '<h3 class="titre-bloc">Relief</h3>'
        + '<div id="zone-relief"><p class="aide">Lecture du relief…</p></div>';

  const pct = (m) => `${Math.round(m / r.longueurBoucle * 100)} %`;
  html += '<h3 class="titre-bloc">Praticabilité vérifiée</h3><table>';
  for (const [qualite, m] of r.qualites) {
    html += `<tr><th scope="row">${echappe(qualite)}</th><td>${formatKm(m)} · ${pct(m)}</td></tr>`;
  }
  html += "</table>";
  html += '<h3 class="titre-bloc">Types de voie</h3><table>';
  for (const [type, m] of r.types) {
    html += `<tr><th scope="row">${echappe(libelleType(type))}</th>`
          + `<td>${formatKm(m)} · ${pct(m)}</td></tr>`;
  }
  html += "</table>";

  // L'avertissement s'affiche avec le resultat, la ou il compte, et pas
  // seulement dans une page que personne n'ouvre.
  html += '<p class="avertissement">La carte peut se tromper. Vérifie le tracé '
        + 'avant de partir, respecte le code de la route et les propriétés '
        + 'privées, et regarde où tu mets les pieds.</p>';
  if (r.boucle) {
    html += '<p class="aide">Les flèches donnent le sens de course, les numéros '
          + 'les kilomètres.</p>';
  }

  bilan.innerHTML = html;
  bilan.hidden = false;

  // Une fois le parcours trouve, c'est la carte qu'on veut voir : sur
  // telephone la feuille se replie et garde ses boutons sous le pouce.
  if (estMobile()) { replie(true); bilanAVoir = true; }
  majHauteurFeuille();
  // Cadrage apres le repli seulement : la marge a reserver n'est pas la meme
  // selon que la feuille couvre le bas de la carte ou non.
  carte.fitBounds(trace.getBounds(), margeCarte());
  if (typeof bilan.focus === "function") bilan.focus({ preventScroll: estMobile() });

  afficheRelief(r);
}

/** Resume d'une ligne, sur la poignee de la feuille repliee. */
function resumeResultat(res) {
  const tours = res.tours || 1;
  const montee = monteeTotale(res);
  resume.textContent = (tours > 1 ? `${formatKm(res.distance / tours)} × ${tours}`
                                  : formatKm(res.distance))
    + (montee !== null ? ` · D+ ${montee} m` : "")
    + (res.repetee < 1 ? " · sans aller-retour" : ` · ${Math.round(res.repetee)} m d'aller-retour`);
}

/**
 * Replace les marqueurs sur le parcours rendu.
 *
 * Quand le point pose ne touche aucune rue — une adresse qui tombe au milieu
 * d'un site, une geolocalisation dans une cour — le moteur accroche le
 * parcours a la voie reliee au reste la plus proche. Laisser le marqueur ou il
 * etait ferait croire que le trace part de la : il suit donc le parcours, et
 * le bilan dit de combien.
 */
function replaceMarqueurs(r) {
  const premier = r.points[0];
  const dernier = r.points[r.points.length - 1];
  if (marqueur && r.deplaceDepart > 0) {
    marqueur.setLatLng(L.latLng(premier[0], premier[1]));
    nomDepart = null;
  }
  if (marqueurArrivee && caseArrivee.checked && r.deplaceArrivee > 0) {
    marqueurArrivee.setLatLng(L.latLng(dernier[0], dernier[1]));
    nomArrivee = null;
  }
  if (r.deplaceDepart > 0 || r.deplaceArrivee > 0) majCoord(true);
}

// --- reperes : sens de course et kilometres --------------------------------
/** Distances cumulees le long d'une suite de points, en metres. */
function cumuls(points) {
  const sortie = [0];
  for (let i = 1; i < points.length; i++) {
    sortie.push(sortie[i - 1] + distanceHaversine(points[i - 1][0], points[i - 1][1],
                                                  points[i][0], points[i][1]));
  }
  return sortie;
}

/** Point situe a `d` metres du debut, et le cap a suivre a cet endroit. */
function pointA(points, cumul, d) {
  let i = 1;
  while (i < cumul.length - 1 && cumul[i] < d) i++;
  const [a, b] = [points[i - 1], points[i]];
  const longueur = cumul[i] - cumul[i - 1];
  const t = longueur > 0 ? Math.min(1, Math.max(0, (d - cumul[i - 1]) / longueur)) : 0;
  const lat = a[0] + (b[0] - a[0]) * t, lon = a[1] + (b[1] - a[1]) * t;
  const est = (b[1] - a[1]) * Math.cos(lat * Math.PI / 180), nord = b[0] - a[0];
  return [lat, lon, Math.atan2(est, nord) * 180 / Math.PI];
}

function poseReperes(points) {
  effaceReperes();
  if (points.length < 2) return;
  const cumul = cumuls(points);
  const total = cumul[cumul.length - 1];
  const pas = total > 30000 ? 2000 : 1000;
  for (let d = pas / 2; d < total - 150; d += pas / 2) {
    const borne = Math.round(d / (pas / 2)) % 2 === 0;
    const [lat, lon, cap] = pointA(points, cumul, d);
    const icon = borne
      ? L.divIcon({ className: "borne", html: `<span>${Math.round(d / 1000)}</span>`,
                    iconSize: [24, 20], iconAnchor: [12, 10] })
      : L.divIcon({ className: "fleche",
                    html: `<span style="transform:rotate(${Math.round(cap - 90)}deg)">➜</span>`,
                    iconSize: [18, 18], iconAnchor: [9, 9] });
    reperes.push(L.marker([lat, lon], { icon, interactive: false, keyboard: false })
                  .addTo(carte));
  }
}

// --- relief ---------------------------------------------------------------
// Quand un denivele est demande, le profil arrive avec le parcours. Sinon il
// est calcule ici, apres coup : le trace est deja a l'ecran et n'attend pas.

async function afficheRelief(res) {
  const jeton = ++jetonRelief;
  let mesure = res.profil || null;
  if (!mesure) {
    try { mesure = await profil(res.points); } catch (e) { mesure = null; }
  }
  if (jeton !== jetonRelief) return;          // un autre parcours a pris la main
  const zone = $("zone-relief");
  const cellule = $("dplus-bilan");
  if (!zone) return;
  const tours = res.tours || 1;
  const demande = res.relief;

  if (!mesure) {
    if (cellule) cellule.textContent = "indisponible";
    zone.innerHTML = '<p class="aide">Relief indisponible pour cette zone. Le '
      + "parcours reste valable, seul le profil manque.</p>"
      + (demande ? '<p class="alerte">Le dénivelé demandé n\'a donc pas pu être pris '
                 + "en compte.</p>" : "");
    return;
  }
  releve = { pour: res, mesure };
  resumeResultat(res);
  const montee = Math.round(mesure.montee * tours);
  const parTour = tours > 1 ? ` <span class="doux">(${Math.round(mesure.montee)} m par tour)</span>` : "";
  if (cellule) cellule.innerHTML = `<b>+${montee} m</b>${parTour}`;

  let html = "<table>"
    + `<tr><th scope="row">Dénivelé positif</th><td><b>+${montee} m</b>${parTour}</td></tr>`
    + `<tr><th scope="row">Dénivelé négatif</th><td>−${Math.round(mesure.descente * tours)} m</td></tr>`
    + `<tr><th scope="row">Altitude</th><td>${Math.round(mesure.mini)} à `
    + `${Math.round(mesure.maxi)} m</td></tr>`;
  if (demande && demande.mode === "cible" && !demande.ignore) {
    html += `<tr><th scope="row">Dénivelé visé</th><td>+${demande.cible} m</td></tr>`;
  }
  html += "</table>";
  html += bilanObjectif(demande, montee, res.distance);

  zone.innerHTML = html
    + svgProfil(mesure, { titre: `Profil du parcours, ${Math.round(mesure.montee)} m `
                                 + "de dénivelé positif" })
    + '<p class="lecture" id="lecture-profil"></p>'
    + '<p class="legende-titre">Pente, sur 150 m :</p>'
    + legendePentes();

  cableSurvol(zone, mesure, res.points);
}

/** Ce que le denivele obtenu dit de la demande, en une phrase. */
function bilanObjectif(demande, montee, distance) {
  if (!demande) return "";
  if (demande.ignore) {
    return '<p class="alerte">Le relief de la zone n\'a pas pu être lu pendant le '
         + "calcul : le dénivelé demandé n'a pas été pris en compte.</p>";
  }
  // Le moteur compare ses candidats sur le meme modele de terrain : c'est sa
  // mesure qui dit si une boucle plus conforme a ete ecartee pour son dessin.
  const obtenu = typeof demande.obtenu === "number" ? demande.obtenu : montee;
  const possible = typeof demande.possible === "number" ? demande.possible : obtenu;
  const ecarteePourSonDessin = (mot) => `Une boucle ${mot} existe ici (${possible} m de `
    + "dénivelé positif), mais elle repasse par les mêmes rues ou longe son propre "
    + "tracé : celle-ci est la meilleure des boucles sans ce défaut.";
  if (demande.mode === "plat") {
    return possible < obtenu - Math.max(15, obtenu * 0.2)
      ? `<p class="info-bloc">${ecarteePourSonDessin("plus plate")}</p>`
      : '<p class="info-bloc">Choisie pour monter le moins possible, à distance égale.</p>';
  }
  if (demande.mode === "max") {
    return possible > obtenu + Math.max(15, obtenu * 0.25)
      ? `<p class="info-bloc">${ecarteePourSonDessin("plus vallonnée")}</p>`
      : '<p class="info-bloc">Choisie pour monter le plus possible, à distance égale.</p>';
  }
  const ecart = montee - demande.cible;
  if (Math.abs(ecart) <= Math.max(15, demande.cible * 0.2)) {
    return `<p class="info-bloc">Proche du dénivelé visé (${ecart >= 0 ? "+" : "−"}`
         + `${Math.abs(ecart)} m).</p>`;
  }
  if (Math.abs(possible - demande.cible) + Math.max(10, demande.cible * 0.1)
      < Math.abs(obtenu - demande.cible)) {
    return `<p class="alerte">${ecarteePourSonDessin("plus proche de ta demande")}</p>`;
  }
  const parKm = Math.round(montee / (distance / 1000));
  return '<p class="alerte">Aucune boucle de cette distance n\'approche mieux les '
       + `${demande.cible} m visés autour de ce départ : la plus proche en fait ${montee} `
       + `(${parKm} m par km). `
       + (ecart < 0 ? "Pour davantage, rapproche le départ des côtes ou allonge la distance."
                    : "Pour moins, éloigne le départ des côtes ou choisis « Le plus plat possible ».")
       + "</p>";
}

/**
 * Survol du profil : un viseur, un point, une ligne de lecture sous le
 * graphique, et le meme point sur la carte. Une infobulle flottante serait
 * rognee par un panneau de trois cents pixels de large, et illisible au doigt.
 */
function cableSurvol(zone, mesure, points) {
  const svg = zone.querySelector("svg.profil");
  const lecture = $("lecture-profil");
  if (!svg || !lecture) return;
  const viseur = svg.querySelector(".viseur");
  const point = svg.querySelector(".point");
  const cumul = cumuls(points);

  const cacheCurseur = () => {
    if (curseurCarte) { carte.removeLayer(curseurCarte); curseurCarte = null; }
  };
  const repos = () => {
    lecture.textContent = `${formatKm(mesure.longueur)}, `
      + `+${Math.round(mesure.montee)} m / −${Math.round(mesure.descente)} m. `
      + "Survole ou touche le profil pour lire un point.";
    viseur.setAttribute("hidden", "");
    point.setAttribute("hidden", "");
    cacheCurseur();
  };

  const montre = (evenement) => {
    const cadre = svg.getBoundingClientRect();
    if (!cadre.width) return;
    const x = (evenement.clientX - cadre.left) / cadre.width * 320;
    const i = indiceEn(x, mesure);
    if (i < 0) return repos();
    const [cx, cy] = positionDe(i, mesure);
    viseur.setAttribute("x1", cx); viseur.setAttribute("x2", cx);
    viseur.removeAttribute("hidden");
    point.setAttribute("cx", cx); point.setAttribute("cy", cy);
    point.removeAttribute("hidden");
    const pente = mesure.pentes[Math.min(i, mesure.pentes.length - 1)] || 0;
    lecture.textContent = `${formatKm(mesure.distances[i])} · `
      + `${Math.round(mesure.altitudes[i])} m · `
      + `${pente >= 0 ? "+" : "−"}${Math.abs(pente).toFixed(1).replace(".", ",")} % `
      + `(${classePente(pente).libelle})`;
    const [lat, lon] = pointA(points, cumul, mesure.distances[i]);
    if (!curseurCarte) {
      curseurCarte = L.circleMarker([lat, lon], { radius: 7, color: "#ffffff", weight: 2,
                                                  fillColor: "#16181d", fillOpacity: 1,
                                                  interactive: false }).addTo(carte);
    } else {
      curseurCarte.setLatLng([lat, lon]);
    }
  };

  svg.addEventListener("pointermove", montre);
  svg.addEventListener("pointerdown", montre);
  svg.addEventListener("pointerleave", repos);
  repos();
}

majCoord(false);
majHauteurFeuille();
