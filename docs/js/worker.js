// Fil de calcul. Le telechargement et la recherche se font ici, hors du fil
// d'affichage : la carte reste manipulable pendant la generation, et les
// lignes d'avancement remontent au fur et a mesure.

import { genere, BoucleIntrouvable } from "./moteur.js";
import { sourceOverpass, DonneesIndisponibles, videCache } from "./overpass.js";
import { ecritGPX, ecritGeoJSON, nomTrace } from "./sortie.js";
import { chargeTerrain, profil } from "./altitude.js";

self.onmessage = async (evenement) => {
  const message = evenement.data;

  if (message.type === "vide-cache") {
    await videCache();
    self.postMessage({ type: "cache-vide" });
    return;
  }

  if (message.type !== "generer") return;
  const p = message.parametres;
  const journal = (ligne) => self.postMessage({ type: "journal", ligne: String(ligne) });

  try {
    // Le relief de la zone n'est demande que si un denivele l'est : le moteur
    // n'appelle source.relief que dans ce cas.
    const source = {
      ...sourceOverpass(),
      relief: (lat, lon, rayon) => chargeTerrain(lat, lon, rayon),
    };
    const resultat = await genere({
      lat: p.lat, lon: p.lon, cibleM: p.km * 1000,
      niveau: p.niveau, arrivee: p.arrivee, rafraichir: p.rafraichir,
      relief: p.relief, variante: p.variante || 0,
      journal, source,
    });

    // Avec un denivele demande, les tuiles de relief sont deja la : le profil
    // se calcule ici, sur les memes donnees que celles qui ont servi a
    // choisir la boucle, et le chiffre affiche est celui qui a ete vise.
    let releve = null;
    if (resultat.relief && !resultat.relief.ignore) {
      releve = await profil(resultat.points).catch(() => null);
    }

    // Le nom porte la distance obtenue, celle que la montre affichera. Quand
    // le parcours est a refaire plusieurs fois, il le dit aussi.
    const tours = resultat.tours || 1;
    const nom = nomTrace(resultat.distance / tours / 1000, !p.arrivee, new Date(), tours);
    self.postMessage({
      type: "fini",
      resultat: {
        points: resultat.points,
        distance: resultat.distance,
        cible: resultat.cible,
        repetee: resultat.repetee,
        accroche: resultat.accroche,
        deplaceDepart: resultat.deplaceDepart,
        deplaceArrivee: resultat.deplaceArrivee,
        longueurBoucle: resultat.longueurBoucle,
        // Plus d'un tour quand aucune boucle unique ne tenait la distance : le
        // GPX n'en contient qu'un, l'interface doit dire combien en faire.
        tours: tours,
        // L'interface annonce les portions longees : sans cette mesure, elle
        // les passait sous silence.
        doublement: resultat.doublement,
        portionsDoublees: resultat.portionsDoublees,
        bouclettes: resultat.bouclettes,
        nbBouclettes: resultat.nbBouclettes,
        types: resultat.types,
        qualites: resultat.qualites,
        boucle: resultat.boucle,
        // Rang de la proposition servie, et s'il en reste d'autres.
        variante: resultat.variante,
        variantesEpuisees: resultat.variantesEpuisees,
        // Denivele demande et obtenu ; le profil, s'il a deja ete calcule.
        relief: resultat.relief,
        profil: releve,
        nom,
        gpx: ecritGPX(resultat.points, nom),
        geojson: ecritGeoJSON(resultat.points),
      },
    });
  } catch (erreur) {
    const attendue = erreur instanceof BoucleIntrouvable
                  || erreur instanceof DonneesIndisponibles;
    self.postMessage({
      type: "erreur",
      message: attendue ? erreur.message
                        : `Erreur inattendue : ${erreur && erreur.message}`,
    });
  }
};
