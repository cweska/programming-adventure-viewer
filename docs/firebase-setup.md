# Class accounts on Firebase

With class accounts on, each student signs in, their Intro to Python and campaign progress saves to Firebase, and
the teacher sees every student on the **Teacher view** page (`/teacher`). With no Firebase settings, the site works
exactly as before: progress stays in each browser.

## How students sign in

- **School Google account (recommended).** The student presses *Sign in with your school Google account*. Nothing
  has to be made ahead of time: the first sign-in makes their record.
- **Username and password (backup).** For a student whose Google sign-in is blocked. The teacher makes these with
  `scripts/firebase/create-students.mjs` and hands out the printed logins.

After signing in, a student types the class **join code** once. Their progress keeps saving if they skip it, and
they show up under *Signed in, not in a class* until they join.

## What is saved

One document per student in `progress/{uid}`: name, school email (or username), class, the Intro to Python
progress (as one JSON text field) and, per campaign module, the furthest part reached and the code there. No
grades, no other student data. Students can read and write only their own document; only accounts listed in
`admins` can read everyone's.

## One-time setup (about 20 minutes)

Use a **separate Firebase project** for Emberkeep, made while signed in with the school Google account so it sits in
the school's Google Cloud organization next to the Student Exchange project. Don't reuse the Student Exchange
project: deploying these rules there would replace that app's rules.

1. **Make the project.** [console.firebase.google.com](https://console.firebase.google.com) > *Add project*, for
   example `emberkeep-classroom`. Analytics can be off. The free Spark plan is enough for a few classes: saves are
   held to one every 20 seconds per student while they work.
2. **Add a web app.** *Project settings > Your apps > Web (</>)*. Copy `apiKey`, `authDomain`, `projectId` and
   `appId`. These are public settings, not secrets.
3. **Turn on sign-in.** *Authentication > Sign-in method*: enable **Google** and **Email/Password**. Then
   *Authentication > Settings > User actions*: turn **off** *Enable create (sign-up)*, so only the teacher's script
   can make username accounts.
4. **Allow the site.** *Authentication > Settings > Authorized domains > Add domain*: `cweska.github.io`.
5. **Make Firestore.** *Firestore Database > Create database*, production mode, a US region (for example
   `us-central1`).
6. **Deploy the rules.** On a computer with Node:

   ```sh
   npm install -g firebase-tools
   firebase login
   firebase deploy --only firestore --project YOUR_PROJECT_ID
   ```

   Run it from this repository's folder (it reads `firebase.json`). If the school domain ever changes, change it in
   `firebase/firestore.rules` and in `SCHOOL_DOMAIN` below.
7. **Make yourself the teacher.** *Firestore Database > Start collection*: collection `admins`, document ID your
   school email in lower case (`carter.weska@cottonwoodclassical.org`), one field such as `name` = your name.
   Add another document for any other teacher.
8. **Give the settings to GitHub Pages.** GitHub > this repository > *Settings > Secrets and variables > Actions >
   Variables > New repository variable*, five times:

   | Variable | Value |
   | --- | --- |
   | `FIREBASE_API_KEY` | `apiKey` from step 2 |
   | `FIREBASE_AUTH_DOMAIN` | `authDomain` from step 2 |
   | `FIREBASE_PROJECT_ID` | `projectId` from step 2 |
   | `FIREBASE_APP_ID` | `appId` from step 2 |
   | `SCHOOL_DOMAIN` | `cottonwoodclassical.org` |

   Then run the **Pages** workflow again (*Actions > Pages > Run workflow*) or merge to `main`.
9. **Make a class.** Open the site, sign in with your school account, open **Teacher view**, and make a class with a
   join code (for example `EMBER8`). Put the code on the board.

### If students' Google sign-in is blocked

Google Workspace for Education can block students under 18 from signing in to apps the school hasn't trusted. If a
student sees "Access blocked", ask the school's Google admin to trust the project's sign-in app (*Admin console >
Security > Access and data control > API controls > Manage third-party app access*, search for the project's
OAuth client ID from *Google Cloud console > APIs & Services > Credentials*). Until then, use username accounts.

## Username accounts (backup)

1. Make a roster file, kept off GitHub (the repository ignores `roster*.csv` and `logins*.csv`):

   ```csv
   username,name
   ava.r,Ava R.
   ```

2. Get a service account key: *Project settings > Service accounts > Generate new private key*. Keep it private.
3. Run a dry run first, then the real run:

   ```sh
   cd scripts/firebase
   npm install
   export GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json
   node create-students.mjs /path/to/roster.csv --project YOUR_PROJECT_ID
   node create-students.mjs /path/to/roster.csv --project YOUR_PROJECT_ID --yes
   ```

   It writes `logins-YOUR_PROJECT_ID.csv` beside the roster with each password. Print the cards, then delete that
   file. Running it again keeps existing passwords unless you add `--reset-passwords`.

## Checking the rules

`firebase/rules-test` has tests for who can read and write what. They need Java:

```sh
cd firebase/rules-test && npm install && npm test
```

## Shared computers

A browser keeps one student's progress. When a different student signs in on the same browser, the last student's
progress is cleared from that browser first (their class copy is safe), and the page reloads with the new student's
own progress.
