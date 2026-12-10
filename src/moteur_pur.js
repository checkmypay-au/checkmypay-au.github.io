// Orchestration PURE : services + fiches → rapport d'écarts. Aucun accès disque :
// les règles arrivent par `reglesAu(date)` et les paramètres de rapprochement par `params`.
// Le pays est un jeu de règles branché (profil.regles). Couche Node : moteur.js.
import { joursFeries, RegleManquante } from './regles_pur.js';
import { classerService, appliquerHeuresSup, appliquerMinimumEngagement } from './classer.js';
import { lignesDues } from './valoriser.js';
import { rapprocher } from './rapprocher.js';
import { analyserHeures } from './heures.js';
import { controlerBanque } from './banque.js';
import { versCents } from './argent.js';
import { ajouterJours, jourSemaine, lundiDe } from './temps.js';

export function verifierProfil(profil) {
  if (!profil?.regles || !profil?.etat) throw new RegleManquante('profil.regles et profil.etat sont requis');
}

/**
 * Lignes payées par catégorie. Un libellé absent de la correspondance ne bloque plus le calcul (S134) : la ligne
 * est mise de côté (hors calcul, hors super) et rendue dans `inconnues`, pour un constat « libellé non reconnu ».
 */
function lignesPayees(fiche, correspondance, semaine) {
  const lignes = {};
  const inconnues = [];
  for (const l of fiche.lignes) {
    const c = correspondance[l.description];
    if (!c) {
      inconnues.push({
        type: 'libelle_non_reconnu',
        libelle: l.description,
        semaine,
        semaines: [semaine],
        fiche: fiche.fichier_source ?? null,
        heures: typeof l.heures === 'number' ? l.heures : null,
        montant_ligne: typeof l.montant === 'number' ? l.montant : null,
        montant: null,
      });
      continue;
    }
    lignes[c] ??= { minutes: 0, cents: 0 };
    lignes[c].minutes += Math.round(l.heures * 60);
    lignes[c].cents += versCents(l.montant);
  }
  return { lignes, inconnues };
}

export function analyserAvec({ services, releve, fiches, correspondance, profil, banque }, { reglesAu, params }) {
  verifierProfil(profil);

  const parSemaine = new Map();
  const semaine = (id) => {
    if (!parSemaine.has(id)) parSemaine.set(id, { semaine: id, services: [], fiche: null, regles: null });
    return parSemaine.get(id);
  };

  for (const s of services) {
    const regles = reglesAu(s.date);
    const classe = classerService(s, regles, joursFeries(regles, profil.etat));
    const sem = semaine(classe.semaine);
    if (sem.regles && sem.regles.date_effet !== regles.date_effet) {
      throw new Error(`Semaine du ${sem.semaine} : changement de règles en cours de semaine (non géré au cycle 1)`);
    }
    sem.regles = regles;
    sem.services.push(classe);
  }

  for (const f of fiches) {
    const { du, au } = f.periode;
    if (jourSemaine(du) !== 1 || ajouterJours(du, 6) !== au) {
      throw new Error(`Fiche ${f.fichier_source} : période non hebdomadaire lundi–dimanche (non géré au cycle 1)`);
    }
    const sem = semaine(lundiDe(du));
    if (sem.fiche) throw new Error(`Deux fiches pour la semaine du ${sem.semaine}`);
    sem.fiche = f;
    sem.regles ??= reglesAu(du);
  }

  const semaines = [...parSemaine.values()].sort((a, b) => a.semaine.localeCompare(b.semaine));
  const inconnues = [];
  for (const s of semaines) {
    appliquerHeuresSup(s.services, s.regles);
    appliquerMinimumEngagement(s.services, s.regles);
    s.du = lignesDues(s.services, s.regles);
    if (s.fiche) {
      const p = lignesPayees(s.fiche, correspondance, s.semaine);
      s.paye = p.lignes;
      inconnues.push(...p.inconnues);
    } else s.paye = {};
  }

  const rapport = rapprocher(semaines, { profil, params, correspondance });
  rapport.constats.push(...inconnues);
  // Relevé au nouveau format : constats d'heures (réel / badgé / validé), à part des écarts d'argent.
  if (releve) rapport.heures = analyserHeures({ releve, fiches, correspondance, profil }, reglesAu);
  // Montant reçu en banque comparé au net de chaque fiche (fichier banque.csv facultatif).
  if (banque) rapport.constats.push(...controlerBanque(fiches, banque));
  return rapport;
}
