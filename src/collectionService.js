import { deferred } from './deferred';
import { syncService } from './syncService';

export const collectionService = {
	async getAllCollections() {
		const d = deferred();
		db.local.get({ collections: {} }, result => {
			d.resolve(result.collections || {});
		});
		return d.promise;
	},

	async setCollection(collectionId, collection) {
		const d = deferred();
		syncService.schedule();
		db.local.get({ collections: {} }, result => {
			result.collections[collectionId] = collection;
			db.local.set({ collections: result.collections }, d.resolve);
		});
		return d.promise;
	},

	async removeCollection(collectionId) {
		const d = deferred();
		syncService.schedule();
		db.local.get({ collections: {} }, result => {
			delete result.collections[collectionId];
			db.local.set({ collections: result.collections }, d.resolve);
		});
		return d.promise;
	},

	async addItemToCollection(collectionId, itemId) {
		const d = deferred();
		syncService.schedule();
		db.local.get({ collections: {} }, result => {
			if (result.collections[collectionId]) {
				result.collections[collectionId].items =
					result.collections[collectionId].items || [];
				if (!result.collections[collectionId].items.includes(itemId)) {
					result.collections[collectionId].items.push(itemId);
				}
			}
			db.local.set({ collections: result.collections }, d.resolve);
		});
		return d.promise;
	},

	async removeItemFromCollection(collectionId, itemId) {
		const d = deferred();
		syncService.schedule();
		db.local.get({ collections: {} }, result => {
			if (
				result.collections[collectionId] &&
				Array.isArray(result.collections[collectionId].items)
			) {
				result.collections[collectionId].items = result.collections[
					collectionId
				].items.filter(id => id !== itemId);
			}
			db.local.set({ collections: result.collections }, d.resolve);
		});
		return d.promise;
	},

	async removeItemFromAllCollections(itemId) {
		const d = deferred();
		syncService.schedule();
		db.local.get({ collections: {} }, result => {
			Object.keys(result.collections).forEach(cId => {
				if (Array.isArray(result.collections[cId].items)) {
					result.collections[cId].items = result.collections[
						cId
					].items.filter(id => id !== itemId);
				}
			});
			db.local.set({ collections: result.collections }, d.resolve);
		});
		return d.promise;
	}
};
