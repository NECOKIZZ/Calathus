import { SHOW_LEAGUE } from "../chains";
import { BASKETS, MODE_LABEL, usd, type Basket } from "../data";
import { BasketMark, Change, Line, Logos, go } from "./shared";

const month = (b: Basket) => (b.history[b.history.length - 1] / b.history[0] - 1) * 100;

/** Baskets as Montra-style rows: italic rank, mark, name + symbol, a sub line, hairlines between. */
export function BasketTable({ rows = BASKETS, compact = false }: { rows?: Basket[]; compact?: boolean }) {
  return (
    <div style={{ overflowX: "auto", margin: "0 -12px" }}>
      <table className="table">
        <thead>
          <tr>
            <th style={{ width: 32 }}>#</th>
            <th>Basket</th>
            <th className="hide-md">Last 30d</th>
            <th className="r">Price</th>
            <th className="r hide-sm">30d</th>
            <th className="hide-md">Inside</th>
            {!compact && SHOW_LEAGUE && <th className="r hide-md">In League</th>}
            <th className="r hide-sm" />
          </tr>
        </thead>
        <tbody>
          {rows.map((b, i) => (
            <tr key={b.id} onClick={() => go(`/basket/${b.id}`)}>
              <td className="rank">{i + 1}</td>
              <td>
                <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <BasketMark basket={b} size={40} />
                  <span style={{ lineHeight: 1.35 }}>
                    <span style={{ display: "block" }}>
                      <span style={{ fontWeight: 500 }}>{b.name}</span> <span className="dim">{b.symbol}</span>
                    </span>
                    <span className="dim" style={{ display: "block", fontSize: 13 }}>
                      {b.creator ? `by ${b.creator} · ` : ""}{b.parts.length} holdings · {MODE_LABEL[b.mode].toLowerCase()}
                    </span>
                  </span>
                </span>
              </td>
              <td className="hide-md">
                <Line data={b.history} w={84} h={30} />
              </td>
              <td className="r" style={{ lineHeight: 1.35 }}>
                <span className="num" style={{ display: "block" }}>{usd(b.price)}</span>
                <Change v={b.change24h} />
              </td>
              <td className="r hide-sm">
                <Change v={month(b)} digits={1} />
              </td>
              <td className="hide-md">
                <Logos basket={b} size={22} link />
              </td>
              {!compact && SHOW_LEAGUE && <td className="r num hide-md">{usd(b.staked, 0)}</td>}
              <td className="r hide-sm">
                <a href={`#/basket/${b.id}`} className="btn-text" style={{ height: "auto", fontSize: 14 }} onClick={(e) => e.stopPropagation()}>
                  Mint
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
