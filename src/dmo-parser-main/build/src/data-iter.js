export class DataIter {
    iter;
    limit;
    consumed = 0;
    constructor(iter, limit = Infinity) {
        this.iter = iter;
        this.limit = limit;
        if (limit < 0 || Number.isNaN(limit))
            throw new Error("Invalid packet length");
        if (iter instanceof DataIter) {
            this.iter = iter;
            this.consumed = 0;
            if (iter.remaining() < this.limit) {
                throw new Error(`Out of range nested iter ${limit} for ${iter.limit}`);
            }
        }
    }
    [Symbol.iterator]() {
        return this;
    }
    ;
    next() {
        if (this.consumed >= this.limit) {
            return { value: undefined, done: true };
        }
        else {
            this.consumed++;
            const result = this.iter.next();
            if (result.done)
                throw new Error("Unexpected end of demo data");
            return result;
        }
    }
    remaining() {
        return this.limit - this.consumed;
    }
}
//# sourceMappingURL=data-iter.js.map