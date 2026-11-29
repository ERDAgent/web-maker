import { deferred } from './deferred';
import { log } from './utils';
import { syncService } from './syncService';

// Creations live in the browser's local storage. When the user is signed in
// to this install's account server, syncService mirrors them to it in the
// background; the calls below only tell it that something changed.
export const itemService = {
	async getItem(id) {
		const d = deferred();
		window.db.local.get(id, result => d.resolve(result[id]));
		return d.promise;
	},

	/**
	 * Fetches all saved item ids
	 */
	async getUserItemIds() {
		return new Promise(resolve => {
			db.local.get('items', result => {
				resolve(result.items || {});
			});
		});
	},

	/**
	 * Fetches all items.
	 */
	async getAllItems() {
		var d = deferred();
		const items = [];

		let itemIds = await this.getUserItemIds();
		itemIds = Object.getOwnPropertyNames(itemIds || {});

		if (!itemIds.length) {
			d.resolve([]);
		}

		for (let i = 0; i < itemIds.length; i++) {
			/* eslint-disable no-loop-func */
			window.db.local.get(itemIds[i], itemResult => {
				items.push(itemResult[itemIds[i]]);
				// Check if we have all items now.
				if (itemIds.length === items.length) {
					d.resolve(items);
				}
			});

			/* eslint-enable no-loop-func */
		}
		return d.promise;
	},

	async setItem(id, item) {
		const d = deferred();
		log(`Starting to save item "${id}"`);

		// Always persist in `code` key for `preserveLastOpenItem` setting.
		// This key is used to retrieve content of last open item.
		db.local.set({ code: item }, () => {});
		if (id === 'code') {
			return Promise.resolve();
		}

		db.local.set({ [id]: item }, () => {
			syncService.schedule();
			d.resolve();
		});
		return d.promise;
	},

	/**
	 * Saves the passed items in the database.
	 * @param {Array} items to be saved in DB
	 */
	saveItems(items) {
		var d = deferred();
		// save new items
		window.db.local.set(items, d.resolve);
		syncService.schedule();
		// Push in new item IDs
		window.db.local.get(
			{
				items: {}
			},
			function (result) {
				/* eslint-disable guard-for-in */
				for (var id in items) {
					result.items[id] = true;
				}
				window.db.local.set({
					items: result.items
				});
				/* eslint-enable guard-for-in */
			}
		);
		return d.promise;
	},

	async removeItem(id) {
		var d = deferred();
		syncService.noteRemoved(id);
		window.db.local.remove(id, d.resolve);
		return d.promise;
	},

	async setItemForUser(itemId) {
		return window.db.local.get(
			{
				items: {}
			},
			function (result) {
				result.items[itemId] = true;
				window.db.local.set({
					items: result.items
				});
				syncService.schedule();
			}
		);
	},

	async unsetItemForUser(itemId) {
		return window.db.local.get(
			{
				items: {}
			},
			function (result) {
				delete result.items[itemId];
				window.db.local.set({
					items: result.items
				});
			}
		);
	}
};
