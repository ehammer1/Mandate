# Delivering ballots: anyone can run a relayer

A ballot is a zero-knowledge proof: the proof itself is the voter's authorisation, so whoever
submits it learns nothing about the voter and can't change the choice. Voters never pay
anything and need no wallet: a **relayer** submits the ballot and pays the network fee.

Any number of relayers can serve a community. The voter's app tries the ones listed in the
community's config (`relayers`) in turn, so if one is down or refuses, the next delivers. As a
last resort the voter can send the ballot from their own wallet.

## Paid back from the community's fund

So that running a relayer costs nothing, a community can open a **ballot-refund fund**
(`contracts/BallotRefunds.sol`):

- Anyone can add money to it: the council, a foundation, residents.
- A relayer delivers each ballot through the fund. The ballot goes to the voting contract
  unchanged and at once (the fund never holds, delays or reorders ballots), and the fund pays the
  relayer back the fee it spent.
- A ballot the voting contract refuses is not paid for.
- Limits, set by the council: the highest gas price repaid, the most paid for one ballot, and how
  many ballots per voter per poll are repaid (a changed vote is repaid too, a few times).
- When the fund is empty or a limit is reached, the ballot is still delivered; only the refund is
  skipped.

**Set it up:** GitHub Actions -> "Deploy a contract" -> `refunds` (and the community's slug, or
empty for the main community). The fund belongs to the community's council. Then send Base ETH to
its address.

## Running a relayer

`broker/relayer.js` (see the top of the file for every setting). With `CONFIG_URL` set to the
community's published config it finds the voting contract, and the refund fund
(`refundsAddress`), by itself; `REFUND_POOL` sets the fund by hand. Ask the community to add your
relayer's address to `relayers` in its config.

A relayer sends ballots on as they come: no waiting, no batching, no reordering, nothing added.
