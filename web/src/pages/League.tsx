import { usd } from "../data";
import { round, standings } from "../league";
import { BasketMark, Change, Logos, go } from "../components/shared";

export function League() {
  const r = round();
  const table = standings(r.pot);
  return (
    <div className="wrap" style={{ paddingTop: 40 }}>
      <div className="dim" style={{ fontSize: 14 }}>
        Week {r.week}
      </div>
      <h1 className="display" style={{ fontSize: 40, marginTop: 6 }}>
        League
      </h1>

      <div style={{ position: "relative", marginTop: 40 }}>
        <span className="glow glow-a" style={{ width: 620, height: 260, left: "15%", top: -40 }} />
        <span className="glow glow-b" style={{ width: 300, height: 200, right: 0, top: -20 }} />
        <div className="glass stack-sm" style={{ position: "relative", display: "grid", gridTemplateColumns: "repeat(4, 1fr)" }}>
          {[
            ["Pot so far", usd(r.pot)],
            ["Ends in", r.endsIn],
            ["Staked", usd(r.staked, 0)],
            ["Funding", "0.02% / day"],
          ].map(([k, v], i) => (
            <div key={k} style={{ padding: "28px 28px", borderLeft: i ? "1px solid var(--line)" : undefined }}>
              <div className="dim" style={{ fontSize: 13 }}>
                {k}
              </div>
              <div className="num" style={{ fontSize: 30, fontWeight: 700, marginTop: 6 }}>
                {v}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ overflowX: "auto", margin: "64px -16px 0" }}>
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 40 }}>#</th>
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
                <td className="num" style={{ color: x.rank === 1 ? "var(--accent)" : "var(--text-3)", fontWeight: 600 }}>
                  {x.rank}
                </td>
                <td>
                  <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <BasketMark basket={x.b} size={34} />
                    <span style={{ fontWeight: 600 }}>{x.b.name}</span>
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
            <div key={n} style={{ borderTop: "1px solid var(--line)", paddingTop: 24 }}>
              <div style={{ color: "var(--accent)", fontVariationSettings: '"wdth" 125', fontWeight: 600, fontSize: 14 }}>{n}</div>
              <div style={{ fontSize: 22, fontWeight: 600, marginTop: 16 }}>{t}</div>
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
