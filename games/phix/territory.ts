/**
 * territory — the capture resolver for completed trails.
 * Produces: TerritoryManager — flood-fill region detection, smallest-region capture, the cell state transitions.
 * Consumes: the grid Uint8Array (0 open / 1 wall / 2 trail / 3 captured) and the live Phix list.
 */
import type { Phix } from './enemies.js';

/** What a completed trail captures: the sealed-off cells and any Phix inside them. */
interface CaptureResult {
    capturedCells: number[];
    capturedPhixes: Phix[];
}

interface TerritoryManagerApi {
    /**
     * Finds the open regions left by a completed trail and captures the
     * smallest one (its cells become 3); every other region is reopened (0).
     * Grid cells: 0 = open, 1 = wall, 2 = trail being drawn, 3 = captured.
     */
    capture(grid: Uint8Array, phixes: Phix[]): CaptureResult;
    /** Flood-fills open cells from (startX, startY), tagging them tempMarker. */
    floodFill(grid: Uint8Array, startX: number, startY: number, tempMarker: number): number[];
}

export const TerritoryManager: TerritoryManagerApi = {
    capture: function (grid, phixes): CaptureResult {
        let regions: number[][] = [];
        let width = 801;
        let height = 601;

        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                let idx = y * width + x;
                if (grid[idx] === 0) {
                    let cells = this.floodFill(grid, x, y, 3 + regions.length);
                    regions.push(cells);
                }
            }
        }

        if (regions.length <= 1) {
            if (regions.length === 1) {
                let cells = regions[0];
                for (let j = 0; j < cells.length; j++) {
                    let val = cells[j];
                    let cx = val % width;
                    let cy = Math.floor(val / width);
                    grid[cy * width + cx] = 0;
                }
            }
            return { capturedCells: [], capturedPhixes: [] };
        }

        // Helper to check if Phix is in region
        let getPhixesInRegion = (regionCells: number[]): Phix[] => {
            let contained: Phix[] = [];
            for (let p of phixes) {
                let pIdx = Math.floor(p.y) * width + Math.floor(p.x);
                if (regionCells.includes(pIdx)) contained.push(p);
            }
            return contained;
        };

        // Find smallest region
        let smallestRegion = regions[0];
        let smallestIndex = 0;
        for (let i = 1; i < regions.length; i++) {
            if (regions[i].length < smallestRegion.length) {
                smallestRegion = regions[i];
                smallestIndex = i;
            }
        }

        let capturedPhixes = getPhixesInRegion(smallestRegion);

        for (let i = 0; i < regions.length; i++) {
            let cells = regions[i];
            if (i === smallestIndex) {
                for (let j = 0; j < cells.length; j++) {
                    let val = cells[j];
                    let cx = val % width;
                    let cy = Math.floor(val / width);
                    grid[cy * width + cx] = 3;
                }
            } else {
                for (let j = 0; j < cells.length; j++) {
                    let val = cells[j];
                    let cx = val % width;
                    let cy = Math.floor(val / width);
                    grid[cy * width + cx] = 0;
                }
            }
        }
        return { capturedCells: smallestRegion, capturedPhixes: capturedPhixes };
    },

    floodFill: function (grid, startX, startY, tempMarker): number[] {
        let width = 801;
        let height = 601;
        let stack: number[] = [startX + startY * width];
        let cells: number[] = [];

        while (stack.length > 0) {
            // guarded by the loop condition: the stack is never empty here
            let val = stack.pop()!;
            let cx = val % width;
            let cy = Math.floor(val / width);
            let idx = cy * width + cx;

            if (grid[idx] !== 0) continue;

            grid[idx] = tempMarker;
            cells.push(val);

            if (cx + 1 < width && grid[idx + 1] === 0) stack.push(val + 1);
            if (cx - 1 >= 0 && grid[idx - 1] === 0) stack.push(val - 1);
            if (cy + 1 < height && grid[idx + width] === 0) stack.push(val + width);
            if (cy - 1 >= 0 && grid[idx - width] === 0) stack.push(val - width);
        }
        return cells;
    }
};
