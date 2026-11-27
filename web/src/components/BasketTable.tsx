import { BASKETS, usd, type Basket } from "../data";
import { BasketMark, Change, Line, Logos, go } from "./shared";

const month = (b: Basket) => (b.history[b.history.length - 1] / b.history[0] - 1) * 100;

export function BasketTable({ rows = BASKETS, compact = false }: { rows?: Basket[]; compact?: boolean }) {
  return (
    <div style={{ overflowX: "auto", margin: "0 -16px" }}>
      <table className="table">
        <thead>
          <tr>
            <th>Name</th>
            <th className="r">Price</th>
            <th className="r">24h</th>
            <th className="r hide-sm">30d</th>
            <th className="hide-md">Last 30 days</th>
            <th className="hide-md">Inside</th>
            {!compact && <th className="r hide-md">In League</th>}
            <th className="r">Action</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => (
            <tr key={b.id} onClick={() => go(`/basket/${b.id}`)}>
              <td>
                <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <BasketMark basket={b} size={34} />
                  <span>
                    <span style={{ display: "block", fontWeight: 600 }}>{b.name}</span>
                    <span className="dim" style={{ display: "block", fontSize: 13 }}>
                      {b.symbol}
                    </span>
                  </span>
                </span>
              </td>
              <td className="r num">{usd(b.price)}</td>
              <td className="r">
                <Change v={b.change24h} />
              </td>
              <td className="r hide-sm">
                <Change v={month(b)} digits={1} />
              </td>
              <td className="hide-md">
                <Line data={b.history} w={120} h={32} />
              </td>
              <td className="hide-md">
                <Logos basket={b} size={24} />
              </td>
              {!compact && <td className="r num hide-md">{usd(b.staked, 0)}</td>}
              <td className="r">
                <span style={{ display: "inline-flex", gap: 10, fontSize: 14 }}>
                  <a href={`#/basket/${b.id}`} className="muted hide-sm">
                    Details
                  </a>
                  <span className="dim hide-sm">|</span>
                  <a href={`#/basket/${b.id}`} style={{ color: "var(--accent)", fontWeight: 600 }} onClick={(e) => e.stopPropagation()}>
                    Buy
                  </a>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
