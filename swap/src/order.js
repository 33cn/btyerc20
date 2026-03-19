import Dexie from 'dexie';

const orderDb = new Dexie('MySwapOrders');

orderDb.version(1).stores({
    orders : '++id,from,to,chain,coin,amount,cost,hash,status,trackId,time'
});

orderDb.open().catch((err) => {
    console.error(`Failed to open db: ${err.stack}`);
});

export async function addOrder(order) {
    return new Promise( async (resolve, reject) =>{
        try {
            const rep = await orderDb.orders.add(order);
            resolve(rep);
        } catch (err) {
            reject(err);
        }
    });
}