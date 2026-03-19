import {
    priceUiInit, ExchangeRateUi
} from './ui.js';

export function getTicker(){
    const url = `/tickerApi`;
    $.ajax({
        url: url,
        type: "GET",
        dataType: 'json',
        timeout: 5000,
        success : function (data) {
            if(data.code === 200){
                const result = data.data;
                sessionStorage.setItem('ticker', JSON.stringify(result));
                priceUiInit();
                ExchangeRateUi();
            }
        },
        error: function (error) {
            console.error(error);
        }
    });
}

export function getExchangeNum(amount, symbol){
    const url = `/exchangeApi?amount=` + amount + "&symbol=" + symbol;
    return new Promise((resolve, reject) => {
        $.ajax({
            url: url,
            type: "GET",
            dataType: 'json',
            timeout: 5000,
            success : function (data) {
                if(data.code === 200){
                    resolve(data.rdata);
                }else{
                    reject(new Error("Failed to get exchange rate:" + data.error));
                }
            },
            error: function (error) {
                reject(error);
            }
        });
    });
}

export function noticeTxInfo(from, to, btyNum, costNum, tx){
    const rpcName = import.meta.env.VITE_RECHARGE_NOTICE_RPC_NAME;
    const rpcPass = import.meta.env.VITE_RECHARGE_NOTICE_RPC_PASSWORD;
    const requestData = JSON.stringify({
        jsonrpc: "2.0",
        method: "Exchange.FlashExchangeWeb3",
        params: [{
            cointype : "BNB",
            tokensymbol:"USDT",
            from : from,
            bindAddress:from,
            to:to,
            amount: parseFloat(costNum),
            bamount: parseFloat(btyNum),
            txHash: tx
        }],
        id: 1
    });
    return new Promise((resolve, reject)=>{
        $.ajax({
            url: '/noticeRpc',
            type: 'POST',
            headers: {
                'Authorization': 'Basic ' + btoa(rpcName + ':' + rpcPass)
            },
            data: requestData,
            dataType: 'json',
            contentType: 'application/json',
            success: function(response) {
                resolve(response);
            },
            error: function(error) {
                console.error('Error:', error);
                reject(error);
            }
        });
    });
}

// setInterval(getTicker, 10000);