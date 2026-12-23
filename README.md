# IMDb Speedrunner

A small web app that explores film and television credits to find connections between two people. It shows degrees of separation, the shortest paths found, an interactive people graph, and a popularity-ranked “most achievable” route.

## Deploy

See [DEPLOY.txt](DEPLOY.txt). This edition is designed for Netlify with Git deployment because it includes a serverless function. Netlify Drop is not sufficient for this version.

Set the Netlify environment variable `TMDB_READ_TOKEN` to a newly generated TMDB API Read Access Token. Never place the token in the frontend or commit it to source control.

## Notes

- The application uses TMDB data, not IMDb's database. IMDb is named in the product as the familiar concept, but the app is an independent fan project and is not affiliated with IMDb.
- One shared movie or television credit creates one person-to-person degree.
- The displayed route is the shortest route in the explored credit sample. The search has bounded exploration and cannot guarantee the absolute shortest path across every credit.
- The “most achievable” route ranks shortest routes using available person-popularity signals. Popularity is only a rough stand-in for public recognizability.
- TMDB attribution is shown with the results.
