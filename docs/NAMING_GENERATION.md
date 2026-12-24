# Naming generation

What happens between a brief and four names. The code is in `src/lib/generator`:
`namegen.ts` writes and picks names, `shortlist.ts` checks them.

## The order

1. **Explore.** Four requests run in parallel, one per style: two-word brands,
   natural endings (Ravelry, Basecamp), one-word compounds, fused roots. Each
   first lists sixteen concrete things from the customer's world, then builds up
   to 26 names on them. Once two styles have answered, the rest get five seconds.
2. **Filter.** No model involved: famous names, near-duplicates, template endings,
   feature words (tracker, queue, log), names over 16 letters, and copies of the starting name.
3. **Look up every .com.** Only an explicit "not registered" from the registry
   passes. An unanswered lookup is not a free name.
4. **Judge.** One request grades what is left strong, good or weak and says in one
   line why each name fits. Weak ones are dropped. Repeated styles and word parts
   are pushed down the list so the four names don't look alike.
5. **Check.** Six names at a time get a Quick Check plus five company registers
   (Wikidata, GLEIF, Companies House, EDGAR, the French register).
   A check stops as soon as a name is known to be taken. If the judge passed fewer
   than nine names, the next round is written while this one is being checked.

Looking up domains before choosing favourites is the important part. The first
version chose first, and always chose names somebody owned: obvious names are the
easiest to like and the first to be registered.

## What gets a name rejected

- The exact .com is registered. Another extension, or a `get` prefix, does not
  rescue it.
- An exact match anywhere a company or product would be: registries, app stores,
  code hosts, company registers, LinkedIn.
- An exact match on three or more personal-handle sites (Flickr, Vimeo, Linktree
  and similar). One or two hold the name in reserve. It is used only when fewer
  than four names are completely clear, and the card says which site.
- A capped score, a score under 70, or coverage under 50%.
- A web search that finds a site using the name. This has its own allowance of
  300 searches a month, so it can't use up Deep Research's.

A run makes up to three rounds and 30 full checks within 90 seconds. It returns
four names, or fewer with a message saying so. It never fills the list with names
that failed.

## Names like this one

"Suggest alternatives" on a result sends the searched name as the seed. The styles
stay the same, but the list of concrete things comes from the seed's own meaning,
and anything containing the seed is dropped.

## Providers

`GEMINI_MODEL` is asked first. If it hasn't answered in five seconds, or fails,
`GEMINI_FAST_MODEL` starts beside it, then Groq. The first answer wins and the
others are cancelled. A main model that fails or loses is asked last for the next
five minutes.

## Limits

No registration found is not a purchase guarantee, and a domain can go at any
time. Trademarks, native-speaker checks and recall tests are not part of this.

Live checks, which use real quota:

```powershell
$env:NAMING_LIVE_CHECK=1; npx vitest run src/lib/generator/shortlist.live.test.ts
```

## State

Search and generation state live in the root layout's ResearchSession provider.
Leaving a route does not abort the request, so progress and results survive in-app
navigation. They don't survive a reload.
