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
text field) and, per campaign module, the furthest part reached and the code there. When a student brings in work
from outside their account (see *Work saved before accounts* below), a short record says when, where from, and how
many tasks, quizzes and adventures it added (the newest 20 are kept). No grades, no other student data. Students can
read and write only their own document; only accounts listed in `admins` can read everyone's.

Work a teacher marks complete for a student is kept apart, in `adjustments/{uid}`: what was marked, when, and by
which teacher. Only teachers write it. A student can read their own, so they see "Marked complete by your teacher",
but the marks never go into their own progress, so a teacher can always undo one.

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
4. **Allow the site.** *Authentication > Settings > Authorized domains > Add domain*: `cweska.github.io`. Keep the
   list to `localhost`, the project's own two domains (`…firebaseapp.com` and `…web.app`) and `cweska.github.io`, and
   remove anything else.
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
   until the new rules are deployed, every save from the new site would fail. (The import records are one such
   field. When the rules keep refusing a save that carries one, it is sent again without it, so students' work
   still gets through, but the record is lost.) Teacher marks need the new rules too: until they are deployed,
   students see no marks, and their own work is not affected.
7. **Make yourself the teacher.** *Firestore Database > Start collection*: collection `admins`, document ID your
   school email in lower case (`you@cottonwoodclassical.org`), one field such as `name` = your name.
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
9. **Lock the project down.** The rules already keep the data safe; these steps limit what anyone else can do with
   the project's public settings.
   - **Let the API key work only from this site.**
     [Google Cloud console > Credentials](https://console.cloud.google.com/apis/credentials) (pick the project) >
     *Browser key (auto created by Firebase)* > *Application restrictions: Websites*. Add
     `https://cweska.github.io/*` and `https://YOUR_PROJECT_ID.firebaseapp.com/*` (Google sign-in's window opens
     there), plus `http://localhost:3000/*` if you run the site on your own computer. Leave *API restrictions* as
     Firebase set them. Then sign in on the site once to check that sign-in and saving still work.
   - **Turn on delete protection** for the database, so no one can delete it by mistake:
     `gcloud firestore databases update --database='(default)' --delete-protection --project YOUR_PROJECT_ID`.
   - **Stay on the free Spark plan.** It has no billing, so no one can run up a bill. The worst that can happen is
     that saves to the class stop for the rest of the day, while students' work keeps saving on their computers. If
     you ever move to the Blaze plan, set a budget alert first (*Google Cloud console > Billing > Budgets & alerts*).
10. **Make a class.** Open the site, sign in with your school account, open **Teacher view**, and make a class with a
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

The whole site can be tested with class accounts too, against the same local emulators (Java again, and the
tools installed above): signing in, bringing in work saved before accounts, shared computers, teacher marks and
saves. From the repository folder:

```sh
NEXT_DIST_DIR=.next-cloud npm run build:e2e-cloud
NEXT_DIST_DIR=.next-cloud npm run test:e2e:cloud
```

That build talks only to the emulators, and signs in made-up test accounts. It leaves out any Firebase settings in
`.env.local`, so it always uses the emulators' demo project. `NEXT_DIST_DIR` keeps it apart from the regular build
in `.next`. Without it, the emulator build takes the regular build's place: run `npm run build` again before
`npm start` or `npm run test:e2e`. The custom folder changes `next-env.d.ts`; `git checkout next-env.d.ts` puts that
back. After adding, renaming or removing a page, build both folders again (or delete the one you don't need): each
build's type check also reads the other folder's page types, and old ones make it fail. CI runs the rules tests and
these tests in a job of their own, and checks that the regular build has none of the emulator code.

## Work saved before accounts

Before class accounts, progress was saved only in each browser, and a student can still work without signing in.
The first time a student signs in on a browser that holds work nobody has claimed, the site asks before anything
goes to the class (the rest of the page waits until they answer, so new work doesn't get mixed in with it):

> This computer has saved work from before you signed in: Intro to Python: Units 1–3, 14 tasks done; Leylines
> Awaken: part 5 of 8. Is it yours?

- **Yes, add it to my account**: the work is merged into the student's class copy (nothing either copy has is
  lost), and the teacher view shows an *Imported* tag under their name with what it added.
- **No, it isn't mine**: the work is set aside on that computer, and the student starts from their own class copy.
  The next student who signs in there is asked about it ("Someone set aside saved work on this computer…"). A
  student who said no isn't asked again. A computer keeps at most 8 set-aside bundles; the oldest goes first
  (never the one of the student who is signing in).
- Opening pages or a campaign module without doing anything doesn't count as work, so nobody is asked about that.

**The progress file.** *Your progress* in the account strip has *Download my progress* (a `.json` file with this
browser's Intro to Python and campaign progress) and *Add progress from a file*. A student can carry work from a
computer where Google sign-in is blocked, or from home, and add it to their account. A file made by someone else's
account asks first, and the import record names whose file it was. Adding a file only ever adds work. Signed out,
the strip still offers *Download my progress*, and with class accounts off it offers *Download a copy of my
progress*.

## Signing out on shared computers

A browser keeps one student's progress.

- **Sign out** first sends anything not yet saved to the class, from every tab the student has open. Once the class
  has it all, the browser's copy is cleared and the page reloads with "Signed out. Your work is saved to your
  class." The next student starts fresh.
- If the last save can't get through (no internet, or the class isn't taking saves), the student can choose *Sign
  out anyway*. The work then stays on that computer, and goes to the class the next time that student signs in
  there.
- If a student signed out anyway (or never signed out) and a different student signs in on the same browser, the
  last student's work is set aside for them (not deleted), and the page reloads with the new student's own
  progress. When the first student signs in there again, their set-aside work comes back without a question. If
  they had signed out anyway and nothing was saved to their class copy since, the set-aside work is the newest, so
  its code and choices win. Otherwise their class copy is newer (they went on working somewhere else): it keeps its
  code and choices, and the set-aside work only adds what the class copy is missing.
- Signing out of this site doesn't sign the student out of Google. On a shared computer, the next student's
  "Sign in with Google" can list the last student's account, and picking it needs no password. Have students
  also sign out of Google when they finish (or use a guest window), so no one signs in as someone else.

## Marking work complete

A teacher can count work as done for a student who did it another way (on paper, in class, or before accounts),
on the **Teacher view** page. A mark only counts the work as done: it never changes what the student did
themselves, so it never counts as a Quick Check pass or a Readiness Check result, and it can always be taken back.

**For one student.** Click the student's name. Under *Mark work complete* is every unit (open one to see its items,
and each lesson's tasks), then each campaign module and its lessons. Quick Checks (and the Readiness Check's practice
forms B and C and its re-check) aren't on the list: they are the student's own check of what they know. Each line
says how it stands:

- **Done** (or *Tested out*): the student did it. There is nothing to mark, and there is no "mark incomplete".
- **Mark complete** (*Mark unit complete*, *Mark module complete*): not done yet. Marking a whole unit counts its
  core items, not the optional ones. Marking a campaign lesson counts the lessons before it too, and a whole
  module counts every lesson in it.
- **Marked by (teacher) · Dec 2** with **Undo**: a teacher marked it. Any teacher can undo any teacher's mark.
- Lines that count as done through another mark say so ("Marked with the whole unit", "Marked with a later
  lesson"). To take those back, undo the mark they name.

The student sees the mark within a few seconds, without reloading: "Marked by your teacher" on the unit page and
"Marked complete by your teacher" on the item page or in the campaign lesson. In the campaign, a marked lesson
opens all its parts, or the student moves on to the lesson after it. The progress table counts marks too: a unit
cell reads `5/10 (2 marked)`, and a campaign cell `Done (marked)`. The CSV download has the same cells.

**For many students.** *Mark complete for many students*, above the table: pick a unit (the whole unit, one item,
or one task of a lesson) or a campaign module (the whole module or one lesson), then who:

- *Everyone shown*: every student in the class picked in *Show*.
- *Ticked students*: the students ticked in the table's first column (the box at the top ticks everyone shown).

*Mark complete…* says how many students it will mark, and skips those who already did it or already have it
marked. After you confirm, it says how it went, for example "Marked for 26 students. 4 already had it." The marks
go out 20 students at a time. If the internet drops while marks are saving, they wait and finish saving once the
connection is back; the Teacher view says so. Keep the page open until it says how it went, because marks that
haven't saved yet are lost if the page closes. If the class turns a save down (for example, the account isn't in
the admins list), the students marked so far keep their marks, and pressing *Mark complete…* again marks only the
rest.

**Undo.** In Intro to Python, Undo gives the student back exactly what they did themselves. In the campaign, Undo
takes the mark away, but once the student's browser has opened the marked lesson, work the student did after that
stays theirs (for example, if they went on to the next lesson and finished parts of it).

Marks need the rules from step 6 deployed. Until they are, the Teacher view says the marks couldn't load, the table
shows only the students' own work, and marking is off.
