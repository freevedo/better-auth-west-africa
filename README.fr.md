# better-auth-west-africa

[English](README.md)

Connexion par numéro de téléphone pour l'Afrique de l'Ouest, construite sur [Better Auth](https://better-auth.com). Les utilisateurs saisissent leur numéro, reçoivent un code par SMS et sont connectés. Ni e-mail ni mot de passe.

> **Version préliminaire.** Des codes sont bien arrivés chez Orange, Moov et Telecel, mais avec quelques messages seulement : le taux d'arrivée et le délai ne sont pas mesurés. Le Burkina Faso (+226) est le seul pays pris en charge.

Pour essayer sans SMS ni compte Orange, lancez l'[application d'exemple](example/README.md) (en anglais).

## Démarrage rapide

De zéro à une connexion qui fonctionne sur votre machine, avec un faux fournisseur qui affiche le code au lieu d'envoyer un SMS. Il vous faut Node 24 et curl.

### Créer l'application

Créez une application vide :

```bash
mkdir my-app
cd my-app
npm init -y
npm pkg set type=module
npm install "better-auth@~1.7.32" better-auth-west-africa
```

Créez ces deux fichiers dans `my-app` :

```ts
// auth.ts
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { createFakeSmsProvider, westAfricaPhone } from "better-auth-west-africa";

export const auth = betterAuth({
  appName: "MonApp", // starts the SMS: "MonApp : votre code est 123456. …"
  baseURL: "http://localhost:3000",
  database: new DatabaseSync("auth.sqlite"),
  session: { expiresIn: 90 * 24 * 60 * 60 }, // 90 days
  plugins: [
    westAfricaPhone({
      // Prints codes in the terminal. Refuses to work in production.
      sms: createFakeSmsProvider({ log: console.info }),
    }),
  ],
});
```

```ts
// server.ts
import { createServer } from "node:http";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth.ts";

createServer(toNodeHandler(auth)).listen(3000, "localhost");
```

Créez les tables de la base de données. Répondez oui quand on vous le demande, pour installer la commande `auth` puis pour appliquer la migration :

```bash
npx auth@1.7.32 migrate
```

Démarrez le serveur. Il reste en marche et n'affiche rien pour l'instant :

```bash
node server.ts
```

### Se connecter

Ouvrez un **deuxième terminal** dans `my-app` et demandez un code :

```bash
curl -X POST http://localhost:3000/api/auth/phone-number/send-otp \
  -H "content-type: application/json" \
  -d '{"phoneNumber":"70 12 34 56"}'
```

Le premier terminal affiche une ligne qui commence par `[fake SMS]`. Remplacez `123456` ci-dessous par le code de cette ligne :

```bash
curl -X POST http://localhost:3000/api/auth/phone-number/verify \
  -H "content-type: application/json" \
  -c cookies.txt \
  -d '{"phoneNumber":"70 12 34 56","code":"123456"}'
```

Le cookie de session est maintenant dans `cookies.txt`. Utilisez-le pour voir l'utilisateur connecté :

```bash
curl -b cookies.txt http://localhost:3000/api/auth/get-session
```

Le serveur affiche aussi l'avertissement `No trusted client IP`. C'est normal ici ; voyez [Adresse IP du client](#adresse-ip-du-client) avant le lancement. Un deuxième code pour le même numéro dans les 30 secondes est refusé, voyez [Limites d'envoi](#limites-denvoi).

### Dans le navigateur

Dans votre code front-end, utilisez le client de Better Auth à la place de curl :

```ts
// auth-client.ts
import { createAuthClient } from "better-auth/client";
import { westAfricaPhoneClient } from "better-auth-west-africa/client";

export const authClient = createAuthClient({ plugins: [westAfricaPhoneClient()] });

await authClient.phoneNumber.sendOtp({ phoneNumber: "70 12 34 56" });
await authClient.phoneNumber.verify({ phoneNumber: "70 12 34 56", code: "123456" });
```

Cet exemple suppose que votre page et Better Auth sont à la même adresse. Sinon, passez l'adresse du serveur comme `baseURL` à `createAuthClient`, et suivez la documentation de Better Auth sur les origines de confiance (trusted origins), CORS et les cookies.

Pour une page de connexion complète, voyez l'[application d'exemple](example/README.md) (en anglais).

`70123456`, `+226 70 12 34 56` et `0022670123456` désignent la même personne. Le numéro est enregistré sous la forme `+22670123456`.

Un nouvel utilisateur reçoit un nom vide et une adresse e-mail de remplacement qui se termine par `@phone.invalid`, car Better Auth exige une adresse e-mail. N'envoyez pas d'e-mail à cette adresse.

## Orange Burkina Faso

Créez une application sur [developer.orange.com](https://developer.orange.com) avec l'API SMS pour le Burkina Faso, achetez un forfait SMS et placez les identifiants de l'application dans votre environnement (voir [.env.example](.env.example)). Chaque envoi réel est facturé.

### Avec Better Auth

Dans le `auth.ts` du [démarrage rapide](#démarrage-rapide), remplacez la ligne d'import de `better-auth-west-africa` et `plugins`, et gardez tout le reste :

```ts
// auth.ts: what changes
import { westAfricaPhone } from "better-auth-west-africa";
import { createOrangeSmsProvider } from "better-auth-west-africa/orange";

// In betterAuth({ … }):
plugins: [
  westAfricaPhone({
    sms: createOrangeSmsProvider({
      clientId: process.env.ORANGE_CLIENT_ID!,
      clientSecret: process.env.ORANGE_CLIENT_SECRET!,
      senderAddress: process.env.ORANGE_SENDER_ADDRESS, // optional
      senderName: process.env.ORANGE_SENDER_NAME, // optional
    }),
  }),
],
```

Node ne lit pas un fichier `.env` de lui-même. Si vos identifiants sont dans un tel fichier, démarrez le serveur avec `node --env-file=.env server.ts`, et gardez ce fichier hors de git.

### Sans Better Auth

`better-auth-west-africa/orange` n'a pas besoin que Better Auth soit installé. Utilisez-le pour des codes ou tout autre SMS.

```ts
import { createOrangeSmsProvider, SmsError } from "better-auth-west-africa/orange";

const sms = createOrangeSmsProvider({
  clientId: process.env.ORANGE_CLIENT_ID!,
  clientSecret: process.env.ORANGE_CLIENT_SECRET!,
});

try {
  const { reference } = await sms.send("+22670123456", "Votre commande est prête.");
  // Keep `reference` to match this SMS with its delivery receipt later. It can be missing.
} catch (error) {
  if (error instanceof SmsError) console.error(error.reason);
  else throw error;
}
```

Le numéro doit avoir la forme `+22670123456` : `send` ne le vérifie pas et ne le reformate pas. `parsePhoneNumber` le fait, mais il vient de l'import principal `better-auth-west-africa`, qui a besoin de Better Auth.

### Nom d'expéditeur

Un nom d'expéditeur est ce que le destinataire voit comme auteur : jusqu'à 11 lettres, chiffres ou espaces. Pour en demander un, ouvrez l'écran **Configure** de votre application sur developer.orange.com et choisissez **Request SN**. L'approbation prend jusqu'à 5 jours ouvrés, et vous ne devez pas utiliser le nom avant.

L'option `senderName` existe mais n'a pas été testée avec Orange.

Sans nom d'expéditeur, le nom par défaut d'Orange est utilisé. Orange indique que certains pays n'acceptent plus le nom par défaut, sans préciser lesquels.

### Solde

`checkBalance()` vous indique le nombre de SMS restant dans vos forfaits SMS pour le Burkina Faso et leur date d'expiration, pour que vous puissiez en racheter avant que la connexion cesse de fonctionner. Il n'envoie aucun SMS et, contrairement à un envoi, peut être relancé sans risque.

```js
// check-balance.mjs
import { createOrangeSmsProvider } from "better-auth-west-africa/orange";
import { alertSomeone } from "./alert.mjs"; // your own function

const sms = createOrangeSmsProvider({
  clientId: process.env.ORANGE_CLIENT_ID,
  clientSecret: process.env.ORANGE_CLIENT_SECRET,
});

let balance;
try {
  balance = await sms.checkBalance();
} catch (error) {
  // A failed check is not a healthy Bundle.
  await alertSomeone(`SMS Balance check failed: ${error.message}`);
  process.exit(1);
}

const { smsLeft, expiresAt, warnings } = balance;
if (warnings.length) {
  const date = expiresAt?.toISOString() ?? "none";
  await alertSomeone(`SMS Bundle: ${warnings.join(", ")}. ${smsLeft} SMS left, expiry: ${date}`);
}
```

Lancez-le une fois par jour, par exemple avec cron. Utilisez des chemins complets, car cron a un `PATH` minimal :

```cron
0 8 * * * cd /path/to/app && /path/to/node --env-file=.env check-balance.mjs
```

| Avertissement | Signification |
| --- | --- |
| `LOW` | Moins de 100 SMS restants |
| `EXPIRES_SOON` | La date d'expiration est dans 3 jours ou moins |
| `EXPIRED` | Tous les forfaits SMS ont expiré |
| `NO_BUNDLE` | Orange ne liste aucun forfait SMS pour le Burkina Faso |

Un solde sain n'a aucun avertissement. `smsLeft` additionne les forfaits SMS non expirés, et `expiresAt` est la date la plus proche parmi ceux qui ont encore des SMS, ou parmi tous quand aucun n'en a. C'est la date la plus tardive quand tous ont expiré, et `null` quand il n'y a aucun forfait SMS.

## Limites d'envoi

Chaque SMS coûte de l'argent, les limites d'envoi sont donc toujours actives. Voici les valeurs par défaut :

```ts
westAfricaPhone({
  sms,
  limits: {
    cooldownSeconds: 30, // between two codes to one number
    perNumberPerHour: 5,
    perIpPerHour: 20, // mobile users often share an IP address
    dailyCap: 200, // SMS for the whole app, resets at midnight UTC
  },
  onDailyCapReached: () => alertSomeone(),
});
```

Une demande refusée n'envoie rien et laisse le code précédent valide. L'erreur a un `code` et un `retryAfterSeconds` :

| Code | Statut | Signification |
| --- | --- | --- |
| `SEND_LIMIT_REACHED` | 429 | Ce numéro ou cette adresse IP doit attendre |
| `DAILY_CAP_REACHED` | 503 | **Personne** ne peut obtenir de code avant minuit UTC |

Fixez `dailyCap`, le plafond quotidien, au-dessus de votre journée la plus chargée : un attaquant qui l'atteint bloque les nouvelles connexions pour tout le monde, mais ne peut pas vider votre forfait SMS.

Les compteurs sont conservés dans une table `smsCounter` de votre base de données, avec les numéros de téléphone et les adresses IP hachés. Créez-la avec `npx auth@1.7.32 migrate`, ou `npx auth@1.7.32 generate` pour Prisma et Drizzle.

### Vos propres règles

Tous ces réglages sont facultatifs :

```ts
westAfricaPhone({
  sms,
  allowedAttempts: 5,
  limits: {
    perNumber: [
      { codes: 3, seconds: 600 },
      { codes: 6, seconds: 86_400 },
    ],
    refundFailedSends: true,
  },
});
```

- `allowedAttempts` : le nombre d'essais erronés qu'un code autorise, 3 par défaut. Après le dernier, même le bon code est refusé (403 `TOO_MANY_ATTEMPTS`) et l'utilisateur doit en demander un nouveau.
- `limits.perNumber` : le nombre de codes qu'un numéro peut demander sur les périodes de votre choix, toutes appliquées ensemble. Chaque période commence avec son premier code. La liste **remplace** la valeur par défaut de 5 par heure ; si vous définissez aussi `perNumberPerHour`, les deux s'appliquent.
- `limits.refundFailedSends` : un envoi échoué n'est plus compté dans les limites par numéro et par adresse IP, ni dans le délai entre deux codes, pour que les utilisateurs ne soient pas bloqués quand Orange est en panne. Désactivé par défaut.

Une valeur incorrecte empêche l'application de démarrer.

Avant d'activer `refundFailedSends`, sachez ce que vous risquez. Un envoi échoué n'est pas toujours gratuit : après un délai dépassé (timeout) ou une erreur réseau, le SMS peut quand même arriver et être facturé. Les utilisateurs, comme les attaquants, peuvent aussi réessayer aussitôt. Le plafond quotidien compte toujours chaque tentative, votre forfait est donc protégé, mais les nouvelles tentatives pendant une panne l'épuisent plus vite, et alors **personne** n'obtient de code avant minuit UTC.

### Adresse IP du client

Les appelants dont Better Auth ne peut pas lire l'adresse IP partagent une seule limite de `perIpPerHour`, ce qui peut bloquer de vrais utilisateurs. Il lit l'adresse dans les en-têtes : sans proxy, n'importe qui peut donc aussi contourner la limite en falsifiant un en-tête. Placez l'application derrière un proxy qui le définit.

Après le déploiement, `No trusted client IP` dans le journal signifie que l'adresse n'est pas trouvée. Son absence ne prouve pas que l'en-tête ne peut pas être falsifié : envoyez aussi, depuis l'extérieur, une requête avec un `x-forwarded-for` inventé, et vérifiez que l'adresse IP enregistrée dans la session est bien la vôtre.

Il lit `x-forwarded-for` par défaut. Si vous avez un seul proxy qui écrase cet en-tête avec l'adresse du client, aucun réglage n'est nécessaire. Si l'en-tête contient plusieurs adresses, parce que votre proxy ajoute l'adresse de l'appelant à la suite de celles déjà présentes, ou que vous avez plusieurs proxys, indiquez vos proxys dans `trustedProxies`, sinon l'en-tête est ignoré :

```ts
// auth.ts: inside betterAuth({ … })
advanced: {
  ipAddress: {
    ipAddressHeaders: ["x-forwarded-for"], // only headers your proxy sets
    trustedProxies: ["10.0.0.0/24"], // example: use your own proxies' addresses
  },
},
```

- `ipAddressHeaders` : n'indiquez que les en-têtes définis par votre proxy, qui remplace toute valeur envoyée par le client (ou la complète, avec `trustedProxies`).
- `trustedProxies` : les adresses IP ou les plages CIDR de vos propres proxys, jamais celles de vos clients.

Votre application ne doit être joignable qu'à travers le proxy. Si l'en-tête envoyé par l'appelant passe sans changement, la limite par adresse IP peut être contournée avec une fausse adresse.

Quand vous appelez `auth.api.sendPhoneNumberOTP` depuis votre serveur pour un utilisateur, transmettez ses `headers`, sinon la limite par adresse IP n'est pas appliquée.

## Échecs d'envoi

En cas d'échec, `send` et `checkBalance()` du fournisseur Orange lèvent une `SmsError`. Elle a une `reason`, et le `status` HTTP quand Orange a répondu :

| Raison | Signification |
| --- | --- |
| `CREDENTIALS_REFUSED` | Orange a refusé votre identifiant client, votre secret ou votre jeton |
| `RATE_LIMITED` | Trop de requêtes (Orange autorise 5 SMS par seconde) |
| `SENDER_NAME_REFUSED` | En général, un nom d'expéditeur qu'Orange n'a pas approuvé |
| `REFUSED` | Orange a refusé pour une autre raison. Un forfait SMS vide ou expiré apparaît très probablement ainsi, ce n'est pas encore confirmé : vérifiez avec `checkBalance()` |
| `TIMEOUT` | Pas de réponse en 10 secondes, obtention du jeton comprise |
| `NETWORK_ERROR` | La connexion à Orange a échoué |
| `PROVIDER_ERROR` | Orange a eu une erreur serveur ou a donné une réponse inutilisable |

Ne renvoyez pas automatiquement après `TIMEOUT`, `NETWORK_ERROR` ou `PROVIDER_ERROR` : le SMS est peut-être déjà envoyé et facturé.

Avec Better Auth, l'utilisateur reçoit `SMS_NOT_SENT`, et le plugin ne journalise que la raison : jamais le numéro, le code ni la réponse d'Orange.

Si vous définissez `advanced.backgroundTasks` de Better Auth, celui-ci répond « code sent » avant le départ du SMS, les utilisateurs ne voient donc pas un envoi échoué. La raison est tout de même journalisée.

## Avant le lancement

- [ ] Définissez `NODE_ENV=production`. C'est seulement alors que le faux fournisseur et le secret public par défaut de Better Auth sont refusés.
- [ ] Définissez un vrai `BETTER_AUTH_SECRET`, par exemple avec `openssl rand -base64 32`, et gardez-le hors de git.
- [ ] Donnez à `baseURL` la vraie adresse `https` de votre application.
- [ ] Passez au [fournisseur Orange](#orange-burkina-faso).
- [ ] Exécutez la [migration](#limites-denvoi) sur la base de données de production.
- [ ] Vérifiez que Better Auth trouve l'[adresse IP du client](#adresse-ip-du-client).
- [ ] Choisissez votre [plafond quotidien](#limites-denvoi).
- [ ] Vérifiez le [solde](#solde) chaque jour.
- [ ] Demandez votre [nom d'expéditeur](#nom-dexpéditeur) si vous en voulez un. L'option n'a pas été testée avec Orange.
- [ ] Lisez [qui détient le numéro](#qui-détient-le-numéro), [durée de session](#durée-de-session) et [données personnelles](#données-personnelles).

## Qui détient le numéro

Un code prouve qui détient le numéro **maintenant**, pas qui a créé le compte. Les réseaux attribuent les numéros abandonnés à de nouveaux clients (numéros recyclés), et un fraudeur peut faire transférer le numéro de quelqu'un sur sa propre carte SIM (« SIM swap »). Dans les deux cas, le nouveau détenteur peut se connecter à l'ancien compte.

Ajoutez une vérification supplémentaire avant les paiements, les modifications des informations du compte et les autres actions sensibles. Un autre code par SMS n'est pas une vérification supplémentaire, puisqu'il arrive au même numéro : utilisez quelque chose que le nouveau détenteur n'aurait pas, par exemple un PIN choisi auparavant.

## Durée de session

Chaque nouvelle connexion coûte un SMS. La session par défaut de Better Auth dure 7 jours, les utilisateurs se connectent donc plus souvent. Le [démarrage rapide](#démarrage-rapide) fixe `expiresIn` à 90 jours, ce qui consomme moins de SMS.

Better Auth prolonge la session quand elle est utilisée, au plus une fois par jour. Elle se termine donc après 90 jours sans utilisation, et non 90 jours après la connexion.

Le risque est le téléphone partagé : la personne suivante reste connectée. Affichez un bouton de déconnexion bien visible, et choisissez une durée plus courte si vos utilisateurs partagent souvent leur téléphone.

## Données personnelles

Le paquet et Better Auth conservent dans votre base de données :

- le numéro de téléphone
- l'adresse IP et le navigateur de chaque session
- le code, en clair, jusqu'à son utilisation ou son nettoyage par Better Auth (voir [cette décision](docs/adr/0001-extend-better-auth-phone-plugin.md), en anglais)
- les compteurs d'envoi, avec les numéros de téléphone et les adresses IP hachés

Avec le fournisseur Orange, le numéro et le message sont transmis à Orange.

### La loi au Burkina Faso

Ceci n'est pas un conseil juridique. Lisez le texte et, en cas de doute, consultez un juriste.

- La loi n°037-2026/ALP du 3 août 2026, sur la protection des personnes à l'égard du traitement des données à caractère personnel, a été promulguée par le décret n°2026-1034/PF du 22 septembre 2026. Source, un PDF numérisé en français : [décret n°2026-1034/PF](https://cil.bf/wp-content/uploads/2026/10/DECRET-N%C2%B02026-1034-PF.pdf) ([tous les décrets](https://cil.bf/?page_id=1027)).
- L'article 68 de la loi abroge la loi n°001-2021/AN du 30 mars 2021.
- L'article 67 de la loi donne aux responsables de traitement six mois à compter de son entrée en vigueur pour se mettre en conformité. Nous n'avons pas pu confirmer la date d'entrée en vigueur : vérifiez-la au Journal officiel.

Vérifiez dans le texte :

- si vous devez d'abord déclarer votre traitement, ou demander une autorisation
- ce qu'il faut faire après une violation de données

Parmi les sanctions, l'article 61 mentionne la déclaration ou l'autorisation, et l'article 63 les violations de données.

## Développement

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

Le vocabulaire du projet est dans [GLOSSARY.md](GLOSSARY.md), les décisions sont dans [docs/adr](docs/adr) (tous deux en anglais).

## Versions

Chaque fusion dans `main` lance la CI. Si elle réussit, une version est publiée quand les commits depuis le dernier tag le justifient : la version dans `package.json` et le fichier `CHANGELOG.md` sont mis à jour, puis le tag `vX.Y.Z` et une release GitHub sont créés. Le commit de version est poussé sur `main` avec le secret `RELEASE_TOKEN`, un jeton à permissions fines (Contents : lecture et écriture) d’un administrateur du dépôt, qui doit figurer dans la liste de contournement du ruleset de `main` ; renouvelez-le avant son expiration. La version est ensuite publiée sur npm ; la mise en place et les nouvelles tentatives sont décrites dans [docs/npm-publishing.md](docs/npm-publishing.md) (en anglais).

| Type de commit | Version |
| --- | --- |
| `fix`, `perf` | correctif (0.1.0 → 0.1.1) |
| `feat` | mineure (0.1.0 → 0.2.0) |
| changement incompatible | mineure en dessous de 1.0, majeure ensuite |
| `docs`, `chore`, `ci`, `build`, `test`, `style`, `refactor` | aucune version |

- Les PR sont fusionnées en « squash », c'est donc le **titre de la PR** qui décide de la version. Signalez un changement incompatible avec `!` dans le titre (`feat!: …`). Une ligne `BREAKING CHANGE:` à la fin de la description de la PR compte aussi.
- `revert` ne publie rien, donnez donc le titre `fix:` à une annulation qui doit être publiée.
- Ne créez jamais de tags ni de versions à la main, et ne modifiez pas `CHANGELOG.md`.
- N'écrivez pas `[skip ci]` dans le titre ou la description d'une PR : la version ne serait pas publiée.
- Le workflow pousse le commit de version avec le jeton intégré de GitHub. Si `main` est protégée plus tard, ce jeton ne pourra plus le pousser : il vous faudra un jeton distinct autorisé à pousser sur `main`.

## Licence

MIT
