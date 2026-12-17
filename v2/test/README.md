# Contrôles de la v2

- `bench.py <course.f1.json.gz> <dossier>` : rejoue la course dans Chrome sans écran, OpenF1 simulé à partir du fichier exporté.
  Mesure : erreurs JavaScript, ordre affiché à l'arrivée, fluidité ×1 et ×30 (durée des images, sauts des points), hors ligne, débit OpenF1 (3/s, 30/min).
  Captures 375 et 430 px aux trois moments d'Abu Dhabi 2026 (arrêt T35, VSC T38, arrivée).
- Le serveur local doit servir la racine du dépôt sur le port 8766 : `python3 -m http.server 8766`.
