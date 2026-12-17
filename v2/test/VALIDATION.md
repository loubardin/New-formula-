# Validation du modèle — Abu Dhabi 2026 (session 11436)

Méthode : réglages choisis sur la 1re moitié de la course (tours 1–29), mesures sur la 2e moitié (tours 30–58).
Une seule course : à revalider dès que d'autres courses sont disponibles (`node test/valider.mjs <course.f1.json.gz>`).

| Question | Mesure | Résultat |
|---|---|---|
| Prévoir le prochain secteur | erreur médiane | modèle 0,081 s · même secteur au tour d'avant 0,080 s · médiane 5 tours 0,083 s → plancher de bruit atteint |
| Écart d'un duel 3 tours plus tard | erreur médiane | **combiné 0,73 s** · écart constant 0,89 s · pente seule 0,87 s · rythme seul 0,86 s |
| Sens d'un rapprochement annoncé (pente nette) | % juste | 76 % |
| « Plus rapide / plus lent que prévu » (≥ 90 %) | confirmé au tour suivant | 67 % / 73 % (9 et 15 verdicts : petits effectifs) |
| Décrochage signalé | 3 tours suivants vs tendance | +0,15 s/tour (signalé) contre −0,07 (non signalé) |
| Place de ressortie annoncée avant l'arrêt | ±1 place | 86 % des 35 arrêts |
| Undercut | annonces vérifiables | 2 cas réels, 1 juste → **non validé**, affiché comme estimation |

Réglages retenus : Q = 0,1 · seuil d'incident 3 σ · effet commun sur 240 s · duel sur 9 lignes de secteur, 0,4 × pente + 0,2 × différence de rythme.
