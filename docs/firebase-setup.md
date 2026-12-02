# Class accounts on Firebase

With class accounts on, each student signs in, their Intro to Python and campaign progress saves to Firebase, and
the teacher sees every student on the **Teacher view** page (`/teacher`). With no Firebase settings, the site works
exactly as before: progress stays in each browser.

## How students sign in

Students sign in only with their **school Google account**: they press *Sign in with Google*. Nothing has to be made
ahead of time: the first sign-in makes their record. An account from outside the school can sign in, but it can't
save to a class.

After signing in, a student types the class **join code** once. Their progress keeps saving if they skip it, and
they show up under *Signed in, not in a class* until they join.

## What is saved

One document per student in `progress/{uid}`: name, school email, class, the Intro to Python progress (as one JSON
text field) and, per campaign module, the furthest part reached and the code there. No grades, no other student
data. Students can read and write only their own document; only accounts listed in `admins` can read everyone's.

## One-time setup (about 20 minutes)

Use a **separate Firebase project** for Emberkeep, made while signed in with the school Google account so it sits in
the school's Google Cloud organization next to the Student Exchange project. Don't reuse the Student Exchange
project: deploying these rules there would replace that app's rules.

1. **Make the project.** [console.firebase.google.com](https://console.firebase.google.com) > *Add project*, for
   example `emberkeep-classroom`. Analytics can be off. The free Spark plan is enough for a few classes: saves go
   out one every 40 seconds per student (at most) while they work, and at once when the tab is closed or hidden.
2. **Add a web app.** *Project settings > Your apps > Web (</>)*. Copy `apiKey`, `authDomain`, `projectId` and
   `appId`. These are public settings, not secrets.
3. **Turn on sign-in.** *Authentication > Sign-in method*: enable **Google** only. Leave *Enable create (sign-up)*
   (*Authentication > Settings > User actions*) on: a student's first Google sign-in makes their account, so turning
   it off would block them.

   If you set up this project with an older version of these steps: turn *Enable create (sign-up)* back **on**,
   turn **Email/Password** off, and delete any users ending in `@students.invalid` in *Authentication > Users*.
   Also delete any `roster*.csv` and `logins*.csv` files the old student script used, above all any in this
   repository's folder: they hold students' names and passwords, and the repository no longer ignores them.
4. **Allow the site.** *Authentication > Settings > Authorized domains > Add domain*: `cweska.github.io`.
5. **Make Firestore.** *Firestore Database > Create database*, production mode, a US region (for example
   `us-central1`).
6. **Deploy the rules.** On a computer with Node:

   ```sh
   npm install -g firebase-tools
   firebase login
   firebase deploy --only firestore --project YOUR_PROJECT_ID
   ```

   Run it from this repository's folder (it reads `firebase.json`). The school domain is set in one place,
   `firebase/school.json`. If the school domain changes, change it in `firebase/school.json` (lower case, no `@`),
   deploy the rules (`firebase deploy --only firestore --project YOUR_PROJECT_ID`, which rewrites the rules line
   first), and commit both files.

   Deploy the rules before you merge site changes that save new fields. The rules refuse fields they don't know, so
   until the new rules are deployed, every save from the new site would fail.
7. **Make yourself the teacher.** *Firestore Database > Start collection*: collection `admins`, document ID your
   school email in lower case (`carter.weska@cottonwoodclassical.org`), one field such as `name` = your name.
   Add another document for any other teacher.
8. **Give the settings to GitHub Pages.** GitHub > this repository > *Settings > Secrets and variables > Actions >
   Variables > New repository variable*, four times:

   | Variable | Value |
   | --- | --- |
   | `FIREBASE_API_KEY` | `apiKey` from step 2 |
   | `FIREBASE_AUTH_DOMAIN` | `authDomain` from step 2 |
   | `FIREBASE_PROJECT_ID` | `projectId` from step 2 |
   | `FIREBASE_APP_ID` | `appId` from step 2 |

   Then run the **Pages** workflow again (*Actions > Pages > Run workflow*) or merge to `main`.
9. **Make a class.** Open the site, sign in with your school account, open **Teacher view**, and make a class with a
   join code (for example `EMBER8`). Put the code on the board.

### If students' Google sign-in is blocked

Google Workspace for Education can block students under 18 from signing in to apps the school hasn't trusted. If a
student sees "Access blocked", ask the school's Google admin to trust the project's sign-in app (*Admin console >
Security > Access and data control > API controls > Manage third-party app access*, search for the project's
OAuth client ID from *Google Cloud console > APIs & Services > Credentials*). Until the school's admin trusts the
app, a student's work still saves on that computer, and *Download my progress* keeps a copy.

## Checking the rules

`firebase/rules-test` has tests for who can read and write what. They need Java:

```sh
cd firebase/rules-test && npm install && npm test
```

`npm test` first copies the domain from `firebase/school.json` into the rules, and the tests build every school
address from that file.

## Shared computers

A browser keeps one student's progress. When a different student signs in on the same browser, the last student's
progress is cleared from that browser first (their class copy is safe), and the page reloads with the new student's
own progress.
