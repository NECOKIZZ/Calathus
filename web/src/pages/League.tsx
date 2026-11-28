import { usd } from "../data";
import { LEAGUE } from "../onchain";
import { LeagueLive } from "./LeagueLive";
import { round, standings } from "../league";
import { BasketMark, Change, Logos, Stat, go } from "../components/shared";

export function League() {
  if (LEAGUE) return <LeagueLive />;
  return <LeagueDemo />;
}

/** On a chain without a deployed League: the spec's rules with example baskets. */
function LeagueDemo() {
  const r = round();
  const table = standings(r.pot);
  return (
    <div className="wrap" style={{ paddingTop: 40 }}>
      <div className="eyebrow">Week {r.week}</div>
      <h1 className="display" style={{ fontSize: 56, marginTop: 16 }}>
        The <span className="serif">League</span>
      </h1>
      <p className="lead" style={{ maxWidth: 560 }}>
        Stake basket shares. Funding fills the pot. The best baskets of the week split it.
      </p>

      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 32, marginTop: 48 }}>
        <Stat label="Pot so far" value={usd(r.pot)} sub="example: settles after Monday's open" />
        <Stat label="Ends in" value={r.endsIn} sub={`week ${r.week}`} />
        <Stat label="Staked" value={usd(r.staked, 0)} sub={`${table.length} baskets`} />
        <Stat label="Funding" value="0.02%" sub="a day, on staked shares" />
      </div>

      <div style={{ overflowX: "auto", margin: "88px -12px 0" }}>
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 32 }}>#</th>
              <th>Basket</th>
              <th className="r">This week</th>
              <th className="hide-md">Inside</th>
              <th className="r hide-sm">Staked</th>
              <th className="r">Prize now</th>
            </tr>
          </thead>
          <tbody>
            {table.map((x) => (
              <tr key={x.b.id} onClick={() => go(`/basket/${x.b.id}`)}>
                <td className="rank" style={{ color: x.rank === 1 ? "var(--text)" : undefined }}>{x.rank}</td>
                <td>
                  <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <BasketMark basket={x.b} size={40} />
                    <span>
                      <span style={{ fontWeight: 500 }}>{x.b.name}</span> <span className="dim">{x.b.symbol}</span>
                    </span>
                  </span>
                </td>
                <td className="r">
                  <Change v={x.r} />
                </td>
                <td className="hide-md">
                  <Logos basket={x.b} size={22} />
                </td>
                <td className="r num hide-sm">{usd(x.b.staked, 0)}</td>
                <td className="r num" style={{ color: x.wins ? "var(--text)" : "var(--text-3)" }}>
                  {x.wins ? usd(x.prize) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section className="section" style={{ paddingTop: 120 }}>
        <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 48 }}>
          {[
            ["01", "Stake", "Stake basket shares. You keep the stocks."],
            ["02", "Pay funding", "0.02% a day goes into the week's pot."],
            ["03", "Win", "The top half split it. First takes most."],
          ].map(([n, t, d]) => (
            <div key={n} className="ruled">
              <div className="rank">{Number(n)}</div>
              <div className="display" style={{ fontSize: 30, marginTop: 20 }}>{t}</div>
              <div className="muted" style={{ marginTop: 8 }}>
                {d}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
