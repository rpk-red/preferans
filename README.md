# Preferans – Bun + SolidJS izdanje

Ovaj repozitorijum donosi tročlanu partiju preferansa u realnom vremenu uz Bun server i klijentski interfejs izrađen u SolidJS-u.
Server upravlja kompletnim tokom igre (licitacija, talon, odbacivanje, štihovi), dok moderni interfejs nudi preglednu kontrolnu
ploču i podršku za solo režim protiv dva računara.

## Mogućnosti

- **Multiplayer i solo režim** – svaki sto može da bude otvoren za tri igrača ili za jednog igrača protiv dva bot-a.
- **Bun WebSocket server** – komunikacija u realnom vremenu bez Socket.IO-a, sa podrškom za ponovno spajanje klijenta.
- **SolidJS korisnički interfejs** – pregled igrača, licitacije, talona, trenutnog štih i osvojenih štihova, uz interaktivnu ruku.
- **3D prikaz karata** – Three.js scena raspoređuje vašu ruku u lepezast prikaz kao da držite karte, sa efektima podizanja pri izboru i nagoveštajem dozvoljenih poteza.
- **Automatizovani botovi** – računari licitiraju, uzimaju talon, odbacuju i igraju po pojednostavljenim heuristikama.
- **Nova podela** – odmah započnite narednu ruku kada se završi prethodna.

> Napomena: Implementirana je pojednostavljena verzija preferansa koja pokriva osnovna pravila licitacije i odigravanja štihova.

## Zahtevi

- [Bun](https://bun.sh/) 1.0 ili noviji

## Instalacija

```bash
bun install
```

Instalacija povlači SolidJS i Vite zavisnosti koje se koriste u klijentskom delu.

## Razvojno okruženje

Server i klijent se pokreću odvojeno:

```bash
# Terminal 1 – Bun server
bun run dev:server

# Terminal 2 – SolidJS klijent (Vite dev server)
bun run dev:client
```

- Server podrazumevano sluša na portu **3000** i servira WebSocket endpoint na `/ws`.
- Vite dev server radi na portu **5173** i automatski proksira WebSocket ka Bun serveru.
- Otvorite `http://localhost:5173` u pregledaču, unesite ID stola i ime i pratite partiju u realnom vremenu.

## Produkcioni build

```bash
bun run build:client
bun run dev:server
```

Prvo izgradite klijent (artefakti će se naći u `client/dist`), zatim pokrenite Bun server koji će služiti statičke fajlove i
WebSocket konekciju sa istog porta 3000.

## Testiranje igre

1. Pokrenite server i (opciono) klijent kao što je opisano iznad.
2. Na ekranu za pridruživanje unesite ID stola, npr. `glavna`. Svi igrači koji žele da igraju zajedno moraju da koriste isti ID.
3. Ako testirate lokalno, otvorite više prozora/pregledača ili koristite privatne tabove i prijavite se sa različitim imenima.
4. Za solo probu izaberite opciju **Solo** – server će popuniti preostala mesta botovima koji licitiraju i igraju poteze.
5. Kada je sto pun, pratite licitaciju, uzimanje talona i odigravanje štihova uživo. Po završetku ruke pojaviće se dugme
   **Nova podela**.
6. Ako izgubite vezu, klijent će pokušati automatsko ponovno povezivanje; po otvaranju nove veze šalje se poslednji zahtev za
   pridruživanje.

## Struktura projekta

- `server/index.ts` – Bun server sa logikom igre, botovima i upravljanjem WebSocket konekcijama.
- `client/` – SolidJS aplikacija pokrenuta preko Vite-a.
  - `client/src/App.tsx` – glavna kontrolna tabla i korisničke interakcije.
  - `client/src/index.css` – stilovi za tamni, futuristički izgled stola i 3D ruke.
  - `client/src/components/Hand3D.tsx` – Solid komponenta koja renderuje ruku u Three.js sceni i upravlja interakcijama.
  - `client/vite.config.ts` – Vite konfiguracija sa Solid pluginom i WebSocket proxy podešavanjem.

## Sledeći koraci

- Implementacija kompletnog sistema bodovanja po zvaničnim pravilima preferansa.
- Prikaz istorije rezultata i trajno čuvanje partija.
- Dodavanje korisničkih naloga i autentikacije kako bi se partije mogle nastaviti kasnije.
