/*
 * Photos for Proton
 * Copyright (C) 2026 Akoos <https://akoos.eu>
 *
 * Source:  https://github.com/gitakoos/photos-desktop
 * Website: https://www.photosforproton.eu
 *
 * This file is part of Photos for Proton.
 *
 * Photos for Proton is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

// The worker that reads a file away from the window: one job in, one reply out.

import { replyTo, type ParseJob } from "./parseJobs";

const scope = self as unknown as { onmessage: ((e: MessageEvent<ParseJob>) => void) | null; postMessage: (reply: unknown) => void };

scope.onmessage = (e) => {
  void replyTo(e.data).then((reply) => scope.postMessage(reply));
};
