# Éphémère — Temporary Discussion Bot

Un bot Discord personnel qui vide des salons textuels toutes les **12 heures**,
avec une commande pour **forcer le nettoyage immédiatement** et un **ping optionnel
une heure avant** chaque nettoyage automatique. Messages, photos,
autres pièces jointes, messages épinglés et fils de discussion sont supprimés.
Le salon conserve son identifiant, sa catégorie et ses permissions.

Les salons activés et les échéances sont enregistrés dans un petit fichier
`data/channels.json`. Aucune base de données à installer.

## Autoriser le bot sur Discord

**[Autoriser Éphémère sur le serveur Couple avec les cinq permissions nécessaires](https://discord.com/oauth2/authorize?client_id=1582694735116509246&scope=bot%20applications.commands&permissions=17179943952&guild_id=1582695451357093890&disable_guild_select=true&integration_type=0)**

Ouvre ce lien avec ton compte Discord, vérifie le serveur et clique sur **Autoriser**.
Tu peux aussi l'utiliser si Éphémère est déjà présent pour lui accorder les droits
nécessaires. Le lien cible cette application et ce serveur précis ; il ne contient
aucun token.

### Permissions du bot

| Permission Discord           | Nom anglais          | Utilité                                                             |
| ---------------------------- | -------------------- | ------------------------------------------------------------------- |
| Voir les salons              | View Channel         | Accéder aux salons à nettoyer.                                      |
| Voir les anciens messages    | Read Message History | Parcourir tout l'historique.                                        |
| Gérer les messages           | Manage Messages      | Supprimer les messages, photos et messages épinglés.                |
| Gérer les fils de discussion | Manage Threads       | Supprimer les fils actifs et archivés.                              |
| Gérer les salons             | Manage Channels      | Créer les salons et ajouter l'annonce du nettoyage dans leur sujet. |

Le lien demande ces cinq permissions avec les scopes `bot` et
`applications.commands`. Le code de permissions est `17179943952`.
La permission **Administrateur** et les **Privileged Gateway Intents** ne sont pas
nécessaires.

Pour les rappels, accorde aussi **Envoyer des messages / Send Messages** dans le
salon. La vérification du contenu utilise aussi **Voir les anciens messages /
Read Message History** et **Gérer les fils de discussion / Manage Threads**,
déjà nécessaires au nettoyage. Pour mentionner `@everyone` ou un rôle qui n'est
pas mentionnable, le bot a également besoin de **Mentionner @everyone, @here et
tous les rôles / Mention Everyone**. Un rôle mentionnable ne nécessite pas cette
permission supplémentaire.
Le modérateur qui configure le ping doit lui aussi avoir **Mention Everyone**
dans le salon cible, sauf s'il choisit un rôle mentionnable.

[Autoriser Éphémère avec les permissions de nettoyage et de rappel](https://discord.com/oauth2/authorize?client_id=1582694735116509246&scope=bot%20applications.commands&permissions=17180077072&guild_id=1582695451357093890&disable_guild_select=true&integration_type=0)
ajoute ces deux droits pour cette application. Vérifie également les restrictions
du salon et de sa catégorie. Les réglages de notification de chaque membre peuvent
limiter les notifications reçues, même si la mention est envoyée ; voir les
[règles de mentions Discord](https://docs.discord.com/developers/resources/message#allowed-mentions-object).

Les membres qui utilisent les commandes doivent eux-mêmes avoir **Gérer les salons**.
Le bot vérifie également leurs droits sur le salon ou la catégorie ciblée. Les
autres membres peuvent discuter selon les permissions habituelles du serveur.

### Si le bot répond « I need View Channel… »

Ce message signifie qu'au moins une permission requise manque dans le salon.
Il énumère l'ensemble des droits nécessaires au nettoyage, y compris ceux déjà
accordés. **Gérer les salons** est vérifié séparément lors de l'activation d'un
salon existant.

1. Utilise le lien d'autorisation ci-dessus, puis relance ta commande.
2. Si le problème persiste, ouvre les permissions du salon et de sa catégorie.
   Vérifie les droits effectifs d'Éphémère : une restriction locale peut annuler
   une permission accordée au niveau du serveur.

Le message **Logged in** dans les logs confirme la connexion du bot, pas ses
permissions dans chaque salon.

Pour utiliser ta propre application, crée-la dans le
[Discord Developer Portal](https://discord.com/developers/applications), récupère
son **Application ID** et génère son token dans **Bot**. Dans **OAuth2 → URL
Generator**, sélectionne `bot`, `applications.commands` et les cinq permissions
ci-dessus pour générer ton propre lien. Laisse les intents privilégiés désactivés.
Voir aussi la [documentation de l'autorisation Discord](https://docs.discord.com/developers/topics/oauth2#bot-authorization-flow).

## Commandes Discord

Les réponses aux commandes sont visibles uniquement par le modérateur.

| Commande                                           | Effet                                                                                                                       |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `/temporary create name:discussion`                | Crée un salon vidé toutes les 12 h. L'option `category` permet d'hériter des permissions d'une catégorie.                   |
| `/temporary enable channel:#salon confirm:true`    | Active le nettoyage sur un salon existant, historique déjà présent inclus.                                                  |
| `/temporary clear channel:#salon confirm:true`     | Vide immédiatement un salon temporaire déjà activé, y compris les photos, messages épinglés et fils.                        |
| `/temporary reminder channel:#salon enabled:true`  | Active un rappel avec `@everyone` une heure avant chaque nettoyage automatique. L'option `role` choisit un rôle à la place. |
| `/temporary reminder channel:#salon enabled:false` | Désactive le rappel en conservant le nettoyage automatique.                                                                 |
| `/temporary status channel:#salon`                 | Affiche le prochain nettoyage, le dernier nettoyage terminé et les éventuelles erreurs.                                     |
| `/temporary disable channel:#salon`                | Arrête les prochains nettoyages en conservant le salon et son contenu restant.                                              |

Le premier nettoyage automatique intervient **12 heures après la création ou
l'activation**, puis toutes les 12 heures à partir de cette échéance. Il supprime
tout l'historique antérieur au début du nettoyage, même un message récent. Une
annonce est ajoutée au sujet du salon pour rendre cette règle visible.

`clear` exige `confirm:true` et conserve la prochaine échéance automatique. Deux
nettoyages du même salon ne peuvent pas se chevaucher. Un historique volumineux
peut prendre du temps ; `status` indique si un nettoyage est en cours ou en échec.

`disable` interrompt également un nettoyage en cours entre deux requêtes. Les
demandes de suppression déjà envoyées à Discord peuvent encore se terminer.

### Rappel une heure avant le nettoyage

Les rappels sont **désactivés par défaut**, y compris pour les salons déjà
configurés. Après avoir créé ou activé le salon, choisis la cible du ping :

```text
/temporary reminder channel:#discussion enabled:true
/temporary reminder channel:#discussion enabled:true role:@Membres
```

La première commande mentionne `@everyone`, la seconde uniquement le rôle choisi.
Le message est publié dans le salon concerné **uniquement s'il reste au moins un
message ou un fil de discussion à supprimer**, avec l'heure exacte du nettoyage
et le temps restant. Le salon lui-même est conservé. Un rôle supprimé ou devenu
impossible à mentionner produit une erreur ; le bot ne remplace jamais ce rôle
par `@everyone`.

Un salon vide reste silencieux. Les messages anciens, épinglés ou contenant
uniquement une photo comptent, ainsi que les fils actifs et archivés, publics
ou privés. Si du contenu apparaît pendant la dernière heure, le rappel peut
partir au prochain passage, avec le temps réellement restant. Le bot vérifie
la présence du contenu sans le conserver ; un échec de lecture est signalé
comme une erreur et ne déclenche pas de ping.

Le rappel intervient **11 heures après l'activation**, puis une heure avant
chaque échéance de 12 h, à la fréquence de vérification du bot (30 secondes par
défaut). Une activation du rappel ou un redémarrage pendant cette dernière heure
déclenche le rappel au prochain passage s'il reste du contenu, avec le temps
réellement restant. Une échéance déjà atteinte ne déclenche pas de rappel tardif
et le nettoyage continue
normalement. `/temporary clear` reste immédiat, sans rappel anticipé, et conserve
l'échéance automatique.

Un seul ping est tenté par échéance. Le suivi est sauvegardé avant l'envoi pour
éviter les doublons après un redémarrage. Si l'envoi a un résultat incertain
(coupure réseau ou arrêt du bot), il n'est pas relancé pour cette échéance : le
rappel peut donc manquer. Les erreurs détectées **avant** l'envoi, par exemple
une permission manquante, sont retentées après cinq minutes tant que l'échéance
n'est pas atteinte. Ces erreurs ne repoussent jamais le nettoyage.

`/temporary status` affiche la configuration du rappel, son envoi confirmé ou
non confirmé, et ses éventuelles erreurs. Modifier la cible ou désactiver puis
réactiver le rappel ne renvoie pas de ping s'il a déjà été tenté pour cette
échéance ; la nouvelle cible s'applique alors au cycle suivant. La désactivation
n'annule pas une demande d'envoi déjà partie vers Discord. Le rappel sera
supprimé avec les autres messages lors du nettoyage.

## Installation locale

Utilise **Node.js 24** et npm. Node.js **22.12 ou supérieur** est également pris en
charge.

```sh
npm ci
test -f .env || cp .env.example .env
chmod 600 .env
```

Renseigne ces deux valeurs dans `.env` :

```dotenv
DISCORD_TOKEN=ton_token_de_bot
DISCORD_APPLICATION_ID=ton_application_id
```

Pour l'application Éphémère du lien ci-dessus, l'Application ID est
`1582694735116509246`. Le token reste privé : `.env` est ignoré par Git.

Compile, enregistre les commandes, puis démarre le bot :

```sh
npm run build
node dist/register-commands.js
npm start
```

Laisse le processus tourner pour que le bot reste disponible. En développement,
`npm run dev` le relance après une modification du code.

### Pourquoi le Guild ID est facultatif

Les commandes sont enregistrées **globalement** par défaut, pour les serveurs où
le bot est installé. Discord fournit l'identifiant du serveur à chaque commande :
`DISCORD_GUILD_ID` peut donc rester vide. Le serveur présélectionné dans le lien
d'autorisation n'impose pas de configurer cette variable.

Renseigne `DISCORD_GUILD_ID` seulement pour enregistrer les commandes sur un serveur
de test précis. Si des commandes ont déjà été enregistrées pour ce serveur, elles
restent présentes lors du passage en global et peuvent masquer les mises à jour
globales. Garde alors cet identifiant jusqu'à la suppression de l'ancienne commande
`/temporary` propre au serveur.

Relance `node dist/register-commands.js` après une modification des définitions
des commandes.

## Hébergement sur o2switch

Le bot tourne directement avec Node.js. Le script fourni utilise **flock** et une
tâche cron cPanel pour maintenir une seule instance et la redémarrer après un
arrêt. Cette installation suit les indications d'o2switch pour les
[bots Node.js](https://faq.o2switch.fr/cpanel/logiciels/hebergement-nodejs-multi-version/)
et les [tâches cron avec flock](https://faq.o2switch.fr/cpanel/outils-avances/tache-planifiee-cron/).
Il n'y a pas de serveur web à lancer : aucun domaine ni configuration
**Setup Node.js App / Passenger** n'est nécessaire.

### 1. Installer et configurer

Transfère ou clone le dépôt dans `~/temporary-discussion-bot`, en dehors de
`public_html`. En SSH :

```sh
export PATH="/opt/alt/alt-nodejs24/root/usr/bin:$PATH"
cd ~/temporary-discussion-bot
npm ci
npm run build
test -f .env || cp .env.example .env
chmod 600 .env
nano .env
```

Renseigne le token et l'Application ID comme dans l'installation locale, puis
enregistre les commandes :

```sh
node dist/register-commands.js
```

Si Node 24 n'est pas disponible sur ton compte, remplace `24` par `22` dans le
chemin ; la version doit être au moins 22.12. Le script essaie les deux versions.
Les chemins des exécutables sont documentés par
[o2switch](https://faq.o2switch.fr/guides/nodejs/utiliser-binaire-nodejs-npm-yarn/).

### 2. Ajouter la tâche cron

Dans **cPanel → Cron Jobs / Tâches cron**, sélectionne **Once Per Minute**
(`* * * * *`). Pour obtenir la commande exacte à coller dans le champ **Command** :

```sh
printf '/bin/bash "%s/scripts/o2switch.sh" run\n' "$PWD"
```

La première invocation démarre le bot. Le verrou empêche les suivantes de créer
une deuxième instance. Après un arrêt, la prochaine invocation le relance.
La tâche cron vérifie le processus chaque minute ; le nettoyage reste toutes
les **12 heures**.

### 3. Vérifier le fonctionnement

```sh
bash scripts/o2switch.sh status
tail -n 30 data/bot.log
```

Après **Logged in**, vérifie les permissions avec une création de salon de test :

```text
/temporary create name:test-ephemere
/temporary status channel:#test-ephemere
```

Pour tester la suppression, poste un message et une photo dans ce salon de test,
puis lance `/temporary clear channel:#test-ephemere confirm:true`. Vérifie que le
contenu a disparu et que le salon existe toujours. Ce test supprime réellement
le contenu du salon sélectionné.

### 4. Mettre à jour ou arrêter le bot

```sh
bash scripts/o2switch.sh pause
bash scripts/o2switch.sh resume
```

`resume` prend effet à la prochaine invocation cron. Pour une mise à jour, mets le
bot en pause, attends que `status` confirme l'arrêt, mets à jour les fichiers,
lance `npm ci` et `npm run build`, réenregistre les commandes modifiées, puis
reprends le bot.

Conserve `.env` et `data/` entre les mises à jour. Utilise **un seul processus par
fichier d'état** : ne lance pas `npm start` ou PM2 en parallèle du script cron.

Pour installer les rappels, réenregistre les commandes avec
`node dist/register-commands.js`, accorde les permissions de rappel ci-dessus,
puis active le rappel dans chaque salon souhaité. Les anciens fichiers d'état
(version 1) sont chargés en conservant les échéances et les nettoyages inachevés,
avec les rappels désactivés. La première écriture les passe en version 2 ; fais
une sauvegarde du fichier avant la mise à jour.

## Vérifications et développement

```sh
npm ci
npm run check
```

`check` vérifie les types TypeScript, les tests hors ligne, le formatage et la
compilation de production. Les tests simulent les appels Discord : aucun token
n'est nécessaire et aucun serveur réel n'est contacté. `npm run format` formate
les fichiers. La CI exécute les mêmes vérifications avec Node 22 et 24.

Les sources sont dans `src/` et la compilation génère `dist/`. Docker reste
facultatif ; le fichier Compose fourni conserve l'état dans un volume nommé.
Les vérifications locales, la CI, la connexion Discord et un nettoyage réel sont
des vérifications distinctes. Les permissions Discord et l'environnement o2switch
doivent être vérifiés lors de l'installation.

## Stockage et détails du nettoyage

- Le fichier JSON contient des identifiants, les échéances, la configuration et
  le suivi des rappels, ainsi que des erreurs
  simplifiées. Le bot n'enregistre pas le contenu des messages et ne télécharge
  pas les photos. Sauvegarde `data/channels.json` et garde le dossier privé.
- Les écritures utilisent un fichier temporaire puis un remplacement atomique.
  Un fichier corrompu bloque le démarrage sans être écrasé.
- Les échéances et les limites des nettoyages inachevés survivent aux redémarrages.
  Un échec est retenté après cinq minutes sans repousser le calendrier ni inclure
  les nouveaux messages du salon dans la tentative reprise.
- Les échéances sont vérifiées toutes les 30 secondes. Les limites de l'API et
  les gros historiques peuvent retarder la fin du nettoyage. Les messages de
  plus de deux semaines sont supprimés individuellement.
- Les messages du salon publiés à partir du début du nettoyage sont conservés
  pour le prochain passage. Les anciens fils sont supprimés en entier, y compris
  les nouvelles réponses qu'ils contiennent.
- Seuls les salons textuels ordinaires sont pris en charge : pas les forums,
  salons vocaux, salons d'annonces ou messages privés. Les suppressions ne retirent
  pas les copies déjà téléchargées par les membres.

Variables facultatives dans `.env` :

| Variable               | Valeur par défaut      | Utilité                                                                               |
| ---------------------- | ---------------------- | ------------------------------------------------------------------------------------- |
| `DISCORD_GUILD_ID`     | Vide                   | Enregistrement des commandes sur un seul serveur de test.                             |
| `STATE_PATH`           | `./data/channels.json` | Chemin du fichier d'état.                                                             |
| `CLEANUP_POLL_SECONDS` | `30`                   | Fréquence de vérification des échéances, de 5 à 300 secondes. Le cycle reste de 12 h. |
