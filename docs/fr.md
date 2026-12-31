# Szczecin Transit

Les **prochains passages des bus et des tramways** en temps réel et l’**état
du réseau** près de chez vous à Szczecin (Pologne), dans Gladys.

Intégration non officielle : elle n’est ni affiliée à, ni approuvée par Zarząd
Dróg i Transportu Miejskiego w Szczecinie (ZDiTM), la ville de Szczecin ou les
entreprises qui font rouler les véhicules. Elle ne porte aucun logo et ses noms
n’utilisent pas ces marques (les appareils commencent par **Szczecin –**).

Elle a été testée sur les vraies données ouvertes, jamais dans un vrai
logement : dites-nous sur le forum Gladys comment elle se comporte chez vous.

## Démarrer en 3 étapes

Aucune connaissance technique n’est nécessaire : **pas de compte à créer, pas
de clé**.

1. **Vérifiez l’adresse de votre maison dans Gladys** : _Paramètres →
   Maisons_. La maison doit avoir une position sur la carte. L’intégration
   s’en sert pour trouver les arrêts près de chez vous. La position reste dans
   votre Gladys.
2. **Installez l’intégration** depuis le catalogue, et acceptez l’accès à la
   position de la maison. Ouvrez sa page de configuration et cliquez sur
   **Enregistrer**, sans rien remplir.
3. Ouvrez l’onglet **Découverte** de l’intégration. Les 3 arrêts les plus
   proches y sont proposés, avec la direction de leurs lignes, par exemple
   « Szczecin – Plac Rodła (107 → Police Rynek) », ainsi que l’appareil
   **Szczecin – Réseau**. Cliquez sur **Ajouter** sur chacun de ceux que vous
   voulez.

C’est tout. Vous avez maintenant les **prochains passages** à chaque arrêt et
l’état des tramways et des bus.

Le message en haut de la page de configuration vous dit quoi faire ensuite.
Vous pouvez renommer librement les appareils dans Gladys.

### Afficher les passages sur le tableau de bord

1. Ouvrez le tableau de bord, puis cliquez sur **Éditer**.
2. Ajoutez un widget et choisissez **Passages à Szczecin**.
3. Choisissez l’arrêt, puis enregistrez.

Le widget **État du réseau de Szczecin** s’ajoute de la même façon.

Les passages suivis en temps réel sont en vert, en orange quand ils sont en
retard. Les horaires prévus portent un **~** et sont en gris : « ~12 min » veut
dire « prévu dans 12 minutes ».

### Les courses à la demande

Quelques bus (les lignes **904** et **908** fin décembre 2026) ne roulent que
si un voyageur a commandé la course par téléphone à l’exploitant. Elles sont
affichées avec la mention **à la demande, à réserver** dans le résumé de
l’arrêt et dans le widget. L’intégration ne sait pas si quelqu’un les a
commandées : elles ne comptent donc ni dans **Prochain passage**, **Passage
2**…, ni dans les minutes données aux scènes, et ne déclenchent aucune scène.
Les données ouvertes ne donnent ni le numéro à appeler ni le délai : cherchez
« Transport on demand » sur le site de l’exploitant.

## Surveiller d’autres arrêts (travail, école…)

1. En bas de la page de configuration, cliquez sur **Chercher un arrêt**. Tapez
   le nom de l’arrêt, par exemple « Plac Rodła » ou « brama portowa » (les
   lettres polonaises sont facultatives).
2. La réponse liste les arrêts avec leur numéro et la direction de leurs
   lignes, par exemple `11511 — Plac Rodła (107 → Police Rynek)`.
3. Copiez le numéro (`11511`) dans **Arrêts**, enregistrez, puis ajoutez
   l’arrêt dans l’onglet **Découverte**.

Le numéro à 5 chiffres est aussi écrit sur le panneau de l’arrêt. Les arrêts
d’un même nom sont ses directions et ses quais : choisissez celui où vous
montez.

### Aller plus loin

Le champ **Arrêts** accepte plusieurs numéros séparés par des virgules, un
filtre de lignes après `@` et un nom après `:`.

| Saisie                    | Signification                            |
| ------------------------- | ---------------------------------------- |
| `11511`                   | toutes les lignes de l’arrêt 11511       |
| `20111@8`                 | la ligne 8 seulement                     |
| `20111@8\|10`             | les lignes 8 et 10                       |
| `20111@8:Tram du travail` | la ligne 8, affichée « Tram du travail » |

## Ce que contient chaque appareil

**Arrêt :**

- **Prochain passage**, **Passage 2**… : les minutes d’attente. 999 veut dire
  aucun passage dans les 22 prochaines heures (courses à la demande non
  comptées), ou aucune donnée pour l’instant.
- **Ligne du prochain passage**… : la ligne (« 3 », « 75 »).
- **Prochains passages** : un résumé, par exemple `75 3 min · 107 ~11 min`, ou
  `904 ~8 min (à la demande, à réserver)`.
- **Message de l’arrêt** : ce que l’exploitant écrit sur le panneau de l’arrêt
  (une déviation, une rue fermée), en polonais. Vide la plupart du temps.

**Réseau :** pour les **tramways** et pour les **bus**, un **état** (`Normal`,
`Perturbé`, `Avis` ou `Inconnu`) et le **message** des alertes, avec les
numéros des lignes devant. L’exploitant l’écrit en polonais et souvent en
anglais : avec Gladys en français, c’est le texte anglais qui s’affiche.

Un service interrompu ou réduit, de gros retards ou une alerte grave sont une
perturbation ; toute autre annonce (une déviation, un arrêt déplacé) est un
avis. Une alerte qui ne vise que des arrêts ou des courses précises (même si
elle nomme leur ligne), ou des trains (SKM), est un avis. Une alerte qui ne cite
aucune ligne compte pour les tramways et pour les bus. Les alertes
d’accessibilité sont laissées de côté.

L’état vient des seules alertes de l’exploitant. Les courses supprimées n’y
sont pas forcément : le 30 décembre 2026, il en listait 11 sur son site alors
que ses alertes n’en disaient rien. `Normal` veut donc dire « aucune alerte »,
pas « tous les passages sont assurés ».

## D’où viennent les données

- **Passages** : les tableaux de départ ouverts de la ville, une lecture par
  arrêt et par intervalle (une minute par défaut, 30 secondes au plus court).
  Les serveurs acceptent 100 requêtes par minute et par foyer : au-delà de 25
  arrêts, l’intervalle s’allonge tout seul pour rester à la moitié.
- **Lignes rares** : le tableau d’un arrêt fréquenté ne couvre que la
  prochaine demi-heure ou la prochaine heure. Quand la ligne voulue n’y est
  pas, l’intégration lit les passages des 22 prochaines heures, tous les quarts
  d’heure. Une heure venue de là peut dater de 15 minutes. Si le tableau de
  l’arrêt la contredit entre-temps (un bus retardé), les 22 heures sont relues,
  toutes les 2 minutes au plus ; tant qu’elles ne peuvent pas l’être, le bus
  reste affiché avec un **~**, à l’heure la plus proche encore possible.
- **État du réseau** : les alertes de service ouvertes, toutes les 5 minutes
  par défaut (60 secondes au plus court).

Un passage dont le retard annoncé n’a pas de sens (plus de 2 heures de retard,
ou 15 minutes d’avance) affiche son horaire prévu. Les passages annoncés comme
annulés sont retirés.

Certaines courses s’arrêtent avant le terminus habituel. Le widget montre leur
destination du jour, que les scènes reçoivent aussi (**Direction**) ; le résumé
ne donne que la ligne, et la note de l’exploitant (« seulement jusqu’à… »)
n’est pas affichée.

Quand un serveur est surchargé, ne répond pas ou ne connaît plus une adresse,
l’intégration le laisse tranquille une minute, puis 2, 4… jusqu’à 6 heures, ou aussi
longtemps que le serveur le demande. Si seule la lecture des 22 heures échoue, elle seule
attend : les prochains passages continuent d’arriver. Une lecture ratée ne change rien aux
appareils ; après environ 3 minutes (3 lectures ratées de suite au moins), ils affichent
999, `Inconnu` et « Pas de données pour l’instant » jusqu’à la prochaine bonne lecture, et
la ligne d’état de l’intégration dit pourquoi. Des trams ou des bus perturbés ou rétablis
entre-temps lancent leurs scènes à cette lecture. Au-delà de 5 minutes, le déclencheur de
passage n’annonce pas en retard les seuils franchis entre-temps.

## Scènes

**Déclencheurs :**

- **Passage imminent** : un passage arrive à moins de 1, 2, 3, 5, 10 ou 15
  minutes. Exemple : « quand le 75 est à 5 minutes, allumer l’entrée ».
  - Par défaut, seuls comptent les passages **suivis en direct**. Une heure
    prévue (« ~ ») ne dit ni si le bus est en retard, ni s’il vient. Pour les
    inclure, choisissez « Aussi les passages prévus, non suivis » dans
    **Passages pris en compte**.
  - Le suivi d’un bus peut s’arrêter pendant son approche, même s’il est à
    l’heure. Avec « Suivis en direct seulement », la scène ne part alors pas,
    sauf si le suivi reprend. Avec « Aussi les passages prévus, non suivis »,
    elle part à l’heure prévue, sauf si le bus avait plus de 2 minutes de retard
    ou d’avance à son dernier suivi : l’heure prévue serait fausse.
  - Chaque seuil part une seule fois par course, même si l’heure annoncée
    remonte puis redescend. Un redémarrage de l’intégration oublie ce
    qui est déjà parti. Si Gladys refuse l’événement ou n’est pas joignable, il
    est renvoyé une seule fois, à la lecture suivante, s’il est encore vrai : pas
    pour un bus parti, de nouveau plus loin, ou déjà passé sous un seuil plus
    petit. Si la réponse de Gladys se perd, il n’est pas renvoyé : la scène a pu
    partir.
  - Une course à la demande ne déclenche rien.
  - La scène reçoit la ligne, la direction, les minutes et **Suivi ou prévu**
    (« suivi en direct » ou « prévu, non suivi »), à mettre dans un message.
- **État du réseau modifié** : les tramways ou les bus sont perturbés,
  reviennent à la normale ou reçoivent un avis. Exemple : « si les
  tramways sont perturbés, m’envoyer un message ».

**Actions :**

- **Lire les prochains passages** : par exemple un message chaque matin
  « Votre 75 passe dans {{minutes}} minutes ({{timing}}) ». Sans passage
  certain, les minutes sont vides et le nombre de passages vaut 0 ; le tableau
  cite quand même les courses à la demande.
- **Lire l’état du réseau** : renvoie l’état des tramways ou des bus, le
  message de l’alerte et `normal` (vrai ou faux).

## Dépannage

| Message ou symptôme                                    | Que faire                                                                                                       |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| « indiquez l’adresse de votre maison »                 | _Paramètres → Maisons_ : placez la maison sur la carte, puis enregistrez à nouveau la configuration.            |
| « Gladys n’a pas partagé la position de votre maison » | Réinstallez l’intégration en acceptant l’accès à la position, ou tapez des numéros d’arrêt.                     |
| « Aucun arrêt de Szczecin à moins de 600 m »           | Tapez vous-même les numéros, à l’aide de **Chercher un arrêt**.                                                 |
| « L’arrêt … n’existe pas »                             | Vérifiez le numéro avec **Chercher un arrêt** : 5 chiffres. L’exploitant peut renuméroter un arrêt.             |
| « Les données ouvertes de Szczecin ont mal répondu… »  | Rien à faire : l’intégration réessaie toute seule, après 1 minute puis de plus en plus tard (6 heures au plus). |
| « … daté de … dans le futur : vérifiez l’horloge »     | L’horloge de la machine de Gladys retarde : réglez-la sur l’heure du réseau.                                    |
| « Première lecture… en cours »                         | Attendez la première réponse du serveur, quelques secondes d’habitude, plus s’il est en panne.                  |
| Un arrêt reste à 999                                   | Aucun passage certain dans les 22 prochaines heures, ou un filtre qui ne correspond à aucune ligne.             |
| Une ligne qui s’arrête là manque                       | Le tableau de l’exploitant l’omet si son terminus est juste après, au même endroit (58 et 59 à 11511).          |

## Vie privée, données et licences

- La position de la maison ne sert qu’à chercher les arrêts proches, dans la
  liste livrée avec l’intégration : elle n’est envoyée nulle part. Les numéros
  des arrêts surveillés sont envoyés au serveur des données ouvertes, pour lire
  leurs tableaux.
- Données : **Source : ZDiTM Szczecin (CC0 1.0)**, depuis la
  [page des données ouvertes](https://www.zditm.szczecin.pl/en/zditm/for-developers)
  de la régie des routes et des transports de la ville, sous
  [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Les données
  sont fournies sans aucune garantie.
- ZDiTM et son logo sont ou peuvent être des noms et des marques de leurs
  propriétaires ; cette intégration est non officielle et n’utilise aucun logo.
- Code de l’intégration : licence Apache 2.0.
