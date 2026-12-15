# New-formula-

## Idées retenues pour plus tard

- **Caler l'appli sur la télé.** Les données OpenF1 en direct arrivent environ 3 s après la piste, la télé 30 à 60 s après. On retarde donc l'affichage d'un délai D. On mesure D en touchant « Départ » à l'extinction des feux, on ajuste avec ±1 s et on recale si le streaming saute.
  - Étape 1, gratuite : caler le rejeu sur une course enregistrée.
  - Étape 2 : vrai direct. Il faut l'abonnement OpenF1, un relais (Worker) qui garde la clé et respecte la limite de 60 requêtes par minute, et le nombre de tours de chaque circuit.


## Publier une nouvelle version

À chaque modification, changer la même valeur dans `version.json` et dans `BUILD` (index.html) : les téléphones déjà ouverts se rechargent alors d'eux-mêmes.
